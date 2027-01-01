import 'dotenv/config';
import {PrismaClient} from '@prisma/client';
process.env.DATABASE_URL ||= 'file:./dev.db';
export const db = new PrismaClient();
export const ai = async (path, body) => {
  const res = await fetch((process.env.AI_URL || 'http://localhost:8000')+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  if(!res.ok) throw new Error('Intelligence service returned '+res.status+': '+await res.text());
  return res.json();
};
export const regionInputs = rs => rs.map(r=>({id:r.id,intensity:r.intensity,price:r.baseCostPerHour,pue:r.pue,capacity:r.maxCapacity}));
export const weightsDefault = {carbon:.5,cost:.3,latency:.2,penalty:2};
