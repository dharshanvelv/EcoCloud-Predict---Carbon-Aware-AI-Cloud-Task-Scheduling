import {db} from './shared.js';
export async function seed(){
 const regions=[
 ['aws','us-west-2','Oregon',45,-122,81,68,.19,1.12],
 ['aws','eu-north-1','Stockholm',59,18,91,42,.21,1.1],
 ['gcp','us-central1','Iowa',41,-93,54,210,.17,1.18],
 ['gcp','europe-west4','Netherlands',52,5,67,165,.22,1.13],
 ['azure','centralindia','Pune',18,73,38,480,.15,1.24],
 ['azure','southeastasia','Singapore',1,103,29,390,.24,1.2],
 ['aws','eu-west-1','Ireland',53,-6,62,195,.23,1.15]
 ];
 for(const [provider,regionCode,name,latitude,longitude,renewablePercent,intensity,baseCostPerHour,pue] of regions){
  const id=provider+'-'+regionCode;
  await db.cloudRegion.upsert({where:{id},update:{},create:{id,provider,regionCode,name,latitude,longitude,renewablePercent,intensity,baseCostPerHour,pue,maxCapacity:256}});
  const hour = new Date(); hour.setUTCMinutes(0,0,0);
  const forecasts=[];
  for(let i=0;i<48;i++){
   const timestamp=new Date(+hour+i*3600000);
   const predictedCarbonIntensity=Math.max(35,intensity*(1+.23*Math.sin((timestamp.getUTCHours()-8)*Math.PI/12)));
   forecasts.push({regionId:id,timestamp,predictedCarbonIntensity});
  }
  const existing=await db.carbonForecast.findMany({where:{regionId:id,timestamp:{gte:hour}},select:{timestamp:true}});
  const seen=new Set(existing.map(x=>+x.timestamp));
  const missing=forecasts.filter(x=>!seen.has(+x.timestamp));
  if(missing.length) await db.carbonForecast.createMany({data:missing});
 }
 if(await db.cloudTask.count()) return;
 const rs=await db.cloudRegion.findMany();
 for(let i=0;i<32;i++){
  const r=rs[i%rs.length], start=new Date(Date.now()-(32-i)*3600000), energy=2+(i%6)*.7, carbon=energy*r.intensity/1000, cost=r.baseCostPerHour*2;
  await db.cloudTask.create({data:{name:['Analytics pipeline','Model training','ETL ingestion','Batch inference'][i%4]+' '+String(i+1).padStart(2,'0'),type:['Data Processing','AI Training','ETL','Batch'][i%4],cpuCores:8,memoryGb:32,gpuCount:0,durationHours:2,deadline:new Date(+start+4*3600000),priority:'NORMAL',carbonWeight:.5,costWeight:.3,latencyWeight:.2,status:'COMPLETED',createdAt:start,decision:{create:{regionId:r.id,scheduledStart:start,scheduledEnd:new Date(+start+7200000),predictedEnergyKwh:energy,predictedCarbonKg:carbon,predictedCost:cost,baselineCarbonKg:carbon*1.38,baselineEnergyKwh:energy*1.04,baselineCost:cost*1.12,rlReward:-.3,rationale:'Simulated historical carbon-aware placement.',policyKey:r.id+':'+start.getUTCHours(),feedback:{create:{actualEnergyKwh:energy*1.03,actualCarbonKg:carbon*1.03,actualCost:cost,slaMet:true,feedbackReward:-.3,recordedAt:new Date(+start+7200000)}}}}}});
 }
}
if(process.argv[1]?.endsWith('seed.js')) {await seed(); await db.$disconnect();}
