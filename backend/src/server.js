import express from 'express';
import cors from 'cors';
import cron from 'node-cron';
import {z} from 'zod';
import {db,ai,regionInputs,weightsDefault} from './shared.js';
import {seed} from './seed.js';
const app=express();
app.use(cors()); app.use(express.json({limit:'1mb'}));
const api=express.Router();
app.use('/api/v1',api);
const weightSchema=z.object({carbon:z.number().min(0).max(10),cost:z.number().min(0).max(10),latency:z.number().min(0).max(10),penalty:z.number().min(0).max(100)});
const taskSchema=z.object({name:z.string().min(1).max(120),type:z.string().min(1),cpuCores:z.number().int().positive().max(256),memoryGb:z.number().positive(),gpuCount:z.number().int().min(0).max(16),durationHours:z.number().positive().max(48),deadline:z.string().datetime(),priority:z.enum(['LOW','NORMAL','HIGH']),weights:weightSchema.optional()});
const include={decision:{include:{region:true,feedback:true}}};
async function config(){const s=await db.setting.findUnique({where:{id:'weights'}});return s?JSON.parse(s.value):weightsDefault;}
const defaultProfiles=[
 {name:'general',maxCpu:16,maxMemory:64,maxGpu:0,priceMultiplier:1},
 {name:'compute',maxCpu:256,maxMemory:1024,maxGpu:0,priceMultiplier:1.15},
 {name:'gpu',maxCpu:128,maxMemory:1024,maxGpu:8,priceMultiplier:2.5}
];
async function profiles(){const s=await db.setting.findUnique({where:{id:'profiles'}});return s?JSON.parse(s.value):defaultProfiles;}
api.get('/instance-types',async(_,res)=>res.json(await profiles()));
api.put('/instance-types',async(req,res)=>{
 const list=z.array(z.object({name:z.string().min(1).max(40),maxCpu:z.number().int().positive(),maxMemory:z.number().positive(),maxGpu:z.number().int().nonnegative(),priceMultiplier:z.number().positive()})).min(1).max(20).parse(req.body);
 await db.setting.upsert({where:{id:'profiles'},create:{id:'profiles',value:JSON.stringify(list)},update:{value:JSON.stringify(list)}});
 res.json(list);
});
api.get('/health',(_,res)=>res.json({status:'ok'}));
api.get('/regions',async(_,res)=>res.json(await db.cloudRegion.findMany()));
api.get('/regions/:id/forecast',async(req,res)=>{
 const rows=await db.carbonForecast.findMany({where:{regionId:req.params.id,timestamp:{gte:new Date(Date.now()-3600000)}},orderBy:{timestamp:'asc'},take:48});
 res.json(rows);
});
api.get('/analytics/forecast',async(_,res)=>{
 const regions=await db.cloudRegion.findMany();
 res.json(await ai('/ml/predict',{cpu:8,memory:32,gpu:0,duration:1,deadline:new Date(Date.now()+48*3600000).toISOString(),regions:regionInputs(regions)}));
});
api.post('/tasks',async(req,res)=>{
 const t=taskSchema.parse(req.body), weights=t.weights||await config();
 const regions=await db.cloudRegion.findMany();
 const payload={cpu:t.cpuCores,memory:t.memoryGb,gpu:t.gpuCount,duration:t.durationHours,deadline:t.deadline,regions:regionInputs(regions),weights,profiles:await profiles()};
 const prediction=await ai('/ml/predict',payload);
 const {decision:d,baseline:b,rationale}=await ai('/rl/schedule',payload);
 const task=await db.cloudTask.create({data:{name:t.name,type:t.type,cpuCores:t.cpuCores,memoryGb:t.memoryGb,gpuCount:t.gpuCount,durationHours:t.durationHours,deadline:new Date(t.deadline),priority:t.priority,carbonWeight:weights.carbon,costWeight:weights.cost,latencyWeight:weights.latency,status:'SCHEDULED',decision:{create:{regionId:d.regionId,vmType:d.vmType,scheduledStart:new Date(d.start),scheduledEnd:new Date(d.end),predictedEnergyKwh:d.energy,predictedCarbonKg:d.carbon,predictedCost:d.cost,baselineCarbonKg:b.carbon,baselineEnergyKwh:b.energy,baselineCost:b.cost,rlReward:d.reward,policyKey:d.key,rationale}}},include});
 res.status(201).json({task,prediction:{powerKw:prediction.powerKw},baseline:b});
});
api.get('/tasks',async(req,res)=>{
 const status=req.query.status;
 res.json(await db.cloudTask.findMany({where:status?{status:String(status)}:{},include,orderBy:{createdAt:'desc'}}));
});
api.post('/tasks/:id/complete',async(req,res)=>{
 const t=await db.cloudTask.findUnique({where:{id:req.params.id},include});
 if(!t?.decision) return res.status(404).json({error:'Task not found'});
 if(t.decision.feedback) return res.json(t);
 const d=t.decision;
 const f=z.object({actualEnergyKwh:z.number().positive(),actualCarbonKg:z.number().nonnegative(),actualCost:z.number().nonnegative(),slaMet:z.boolean()}).partial().parse(req.body||{});
 const actualEnergyKwh=f.actualEnergyKwh??d.predictedEnergyKwh*1.03, actualCarbonKg=f.actualCarbonKg??d.predictedCarbonKg*1.03,actualCost=f.actualCost??d.predictedCost,slaMet=f.slaMet??true;
 const reward=-(t.carbonWeight*actualCarbonKg/10+t.costWeight*actualCost/20+(slaMet?0:2));
 const updated=await db.cloudTask.update({where:{id:t.id},data:{status:slaMet?'COMPLETED':'SLA_MISSED',decision:{update:{feedback:{create:{actualEnergyKwh,actualCarbonKg,actualCost,slaMet,feedbackReward:reward}}}}},include});
 await ai('/rl/feedback',{key:d.policyKey,reward});
 res.json(updated);
});
api.get('/rl/config',async(_,res)=>res.json(await config()));
api.put('/rl/config',async(req,res)=>{
 const w=weightSchema.parse(req.body);
 await db.setting.upsert({where:{id:'weights'},create:{id:'weights',value:JSON.stringify(w)},update:{value:JSON.stringify(w)}});
 res.json(w);
});
api.post('/rl/simulate',async(req,res)=>{
 const episodes=z.number().int().min(1).max(500).parse(req.body.episodes??100);
 res.json(await ai('/rl/simulate',{episodes,weights:await config()}));
});
async function comparison(){
 const rows=await db.schedulingDecision.findMany({include:{task:true}});
 return rows.map(d=>({timestamp:d.scheduledStart,carbon:d.predictedCarbonKg,baselineCarbon:d.baselineCarbonKg,energy:d.predictedEnergyKwh,baselineEnergy:d.baselineEnergyKwh??d.predictedEnergyKwh,cost:d.predictedCost,baselineCost:d.baselineCost}));
}
api.get('/analytics/comparison',async(_,res)=>res.json(await comparison()));
api.get('/dashboard/summary',async(_,res)=>{
 const rows=await comparison(), regions=await db.cloudRegion.findMany();
 const tasks=await db.cloudTask.findMany({include:{decision:{include:{feedback:true}}},orderBy:{createdAt:'desc'}});
 const sum=k=>rows.reduce((a,r)=>a+r[k],0);
 res.json({carbonSaved:sum('baselineCarbon')-sum('carbon'),costSaved:sum('baselineCost')-sum('cost'),avgIntensity:regions.reduce((a,r)=>a+r.intensity,0)/(regions.length||1),slaRate:tasks.length?100*tasks.filter(t=>t.status==='COMPLETED').length/(tasks.filter(t=>['COMPLETED','SLA_MISSED'].includes(t.status)).length||1):100,active:tasks.filter(t=>['RUNNING','SCHEDULED','QUEUED'].includes(t.status)).length,regions,tasks:tasks.slice(0,8),comparison:rows});
});
api.put('/regions/:id',async(req,res)=>{
 const data=z.object({renewablePercent:z.number().min(0).max(100),baseCostPerHour:z.number().positive(),pue:z.number().min(1),maxCapacity:z.number().int().positive(),intensity:z.number().positive()}).partial().parse(req.body);
 res.json(await db.cloudRegion.update({where:{id:req.params.id},data}));
});
app.use((err,req,res,next)=>{console.error(err.message);res.status(err instanceof z.ZodError?400:503).json({error:err.message});});
await seed();
let advancing=false;
cron.schedule('* * * * *',async()=>{
 if(advancing)return; advancing=true;
 try{
  const now=new Date();
  await db.cloudTask.updateMany({where:{status:'SCHEDULED',decision:{scheduledStart:{lte:now}}},data:{status:'RUNNING'}});
  const due=await db.cloudTask.findMany({where:{status:'RUNNING',decision:{scheduledEnd:{lte:now}}}});
  for(const t of due) await fetch('http://localhost:'+ (process.env.PORT||3000)+'/api/v1/tasks/'+t.id+'/complete',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 }catch(e){console.error(e.message)}finally{advancing=false}
});
app.listen(process.env.PORT||3000,()=>console.log('EcoCloud API listening'));
