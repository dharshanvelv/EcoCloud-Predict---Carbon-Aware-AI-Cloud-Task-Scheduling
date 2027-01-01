import os, json, math, random, threading
from urllib.request import urlopen
from urllib.parse import urlencode
from functools import lru_cache
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Optional
import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from sklearn.linear_model import Ridge

app = FastAPI(title="EcoCloud Intelligence", version="1.0")
state_path = Path(os.getenv("POLICY_PATH", "policy.json"))
lock = threading.RLock()
policy = {"q": {}, "weights": {"carbon": 0.5, "cost": 0.3, "latency": 0.2, "penalty": 2.0}, "epsilon": 0.15}
if state_path.exists():
    policy.update(json.loads(state_path.read_text()))

def persist():
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = state_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(policy))
    tmp.replace(state_path)

class Region(BaseModel):
    id: str
    intensity: float = Field(gt=0)
    price: float = Field(gt=0)
    pue: float = Field(ge=1)
    capacity: float = Field(ge=0)

class Profile(BaseModel):
    name: str
    maxCpu: int = Field(gt=0)
    maxMemory: float = Field(gt=0)
    maxGpu: int = Field(ge=0)
    priceMultiplier: float = Field(gt=0)

DEFAULT_PROFILES = [
    {"name":"general","maxCpu":16,"maxMemory":64,"maxGpu":0,"priceMultiplier":1},
    {"name":"compute","maxCpu":256,"maxMemory":1024,"maxGpu":0,"priceMultiplier":1.15},
    {"name":"gpu","maxCpu":128,"maxMemory":1024,"maxGpu":8,"priceMultiplier":2.5},
]

class Task(BaseModel):
    cpu: float = Field(gt=0)
    memory: float = Field(gt=0)
    gpu: int = Field(ge=0)
    duration: float = Field(gt=0, le=48)
    deadline: datetime
    regions: list[Region]
    weights: Optional[dict] = None
    profiles: Optional[list[Profile]] = None

def curve(base, hour):
    return max(35, base * (1 + .23 * math.sin((hour - 8) * math.pi / 12)))

@lru_cache(maxsize=128)
def external_forecast(region_id, bucket):
    url = os.getenv("CARBON_FORECAST_URL")
    if not url:
        return {}
    try:
        with urlopen(url + ("&" if "?" in url else "?") + urlencode({"region": region_id}), timeout=3) as response:
            rows = json.load(response)["forecast"]
        return {int(datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).timestamp() // 3600): float(row["intensity"]) for row in rows if float(row["intensity"]) > 0}
    except (OSError, ValueError, KeyError, TypeError):
        return {}

def intensity(region, timestamp):
    points = external_forecast(region.id, int(time.time() // 300))
    return points.get(int(timestamp.timestamp() // 3600), curve(region.intensity, timestamp.hour))

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/ml/predict")
def predict(task: Task):
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    hours = [(now + timedelta(hours=i)).hour for i in range(48)]
    # Fit a harmonic regression to simulated historical demand observations.
    x = np.array([[math.sin(h*math.pi/12), math.cos(h*math.pi/12)] for h in range(24)])
    y = np.array([1 + .18*math.sin((h-9)*math.pi/12) for h in range(24)])
    model = Ridge(alpha=.01).fit(x, y)
    demand = model.predict(np.array([[math.sin(h*math.pi/12), math.cos(h*math.pi/12)] for h in hours]))
    power = task.cpu * .045 + task.memory * .002 + task.gpu * .30
    return {"powerKw": power, "hours": [{"timestamp": (now+timedelta(hours=i)).isoformat(), "demand": float(demand[i]), "powerKw": float(power*demand[i]), "regions": [{"id": r.id, "carbon": intensity(r, now+timedelta(hours=i)), "energyKwh": power*r.pue*task.duration} for r in task.regions]} for i,h in enumerate(hours)]}

@app.post("/rl/schedule")
def schedule(task: Task):
    now = datetime.now(timezone.utc)
    deadline = task.deadline if task.deadline.tzinfo else task.deadline.replace(tzinfo=timezone.utc)
    w = task.weights or policy["weights"]
    candidates = []
    power = task.cpu*.045 + task.memory*.002 + task.gpu*.30
    for r in task.regions:
        if r.capacity < task.cpu:
            continue
        profiles = task.profiles or [Profile(**p) for p in DEFAULT_PROFILES]
        for vm in profiles:
            if task.cpu > vm.maxCpu or task.memory > vm.maxMemory or task.gpu > vm.maxGpu:
                continue
            for offset in range(25):
                start = now + timedelta(hours=offset)
                energy = power*r.pue*task.duration
                carbon = energy*intensity(r, start)/1000
                cost = r.price*task.duration*vm.priceMultiplier
                missed = max(0, ((start+timedelta(hours=task.duration))-deadline).total_seconds()/3600)
                key = r.id + ":" + vm.name + ":" + str(start.hour)
                reward = -(w.get("carbon",.5)*carbon/10 + w.get("cost",.3)*cost/20 + w.get("latency",.2)*offset/24 + w.get("penalty",2)*missed)
                q = policy["q"].get(key, 0)
                candidates.append({"regionId": r.id, "vmType": vm.name, "start": start.isoformat(), "end": (start+timedelta(hours=task.duration)).isoformat(), "energy": energy, "carbon": carbon, "cost": cost, "reward": reward, "key": key, "score": reward + .05*q, "missed": missed, "offset": offset})
    if not candidates:
        raise HTTPException(422, "No instance profile can satisfy the workload")
    if not candidates:
        raise HTTPException(422, "No region has sufficient capacity")
    baseline = min((c for c in candidates if c["offset"] == 0), key=lambda c:c["cost"] + c["missed"]*100)
    feasible = [c for c in candidates if c["missed"] == 0]
    best = max(feasible or candidates, key=lambda c:c["score"])
    return {"decision": best, "baseline": baseline, "rationale": "Selected by weighted carbon, cost and waiting time with deadline penalties."}

class Feedback(BaseModel):
    key: str
    reward: float

@app.post("/rl/feedback")
def feedback(f: Feedback):
    with lock:
        old = policy["q"].get(f.key, 0)
        policy["q"][f.key] = old + .2*(f.reward-old)
        persist()
    return {"q": policy["q"][f.key]}

class Simulation(BaseModel):
    episodes: int = Field(default=100, ge=1, le=500)
    weights: Optional[dict] = None

@app.post("/rl/simulate")
def simulate(s: Simulation):
    rng = random.Random(42)
    curve_data = []
    with lock:
        if s.weights:
            policy["weights"].update(s.weights)
        w = policy["weights"]
        for i in range(s.episodes):
            epsilon = max(.02, .25 * (1-i/s.episodes))
            rewards, reductions = [], []
            for _ in range(20):
                hour = rng.randrange(24)
                energy = rng.uniform(1, 8)
                regions = [("aws-us-west-2",68,.19),("aws-eu-north-1",42,.21),
                           ("gcp-us-central1",210,.17),("azure-centralindia",480,.15)]
                actions = [(rid, offset, energy*curve(base,(hour+offset)%24)/1000, price)
                           for rid,base,price in regions for offset in range(4)]
                scores = [-(w.get("carbon",.5)*c/10 + w.get("cost",.3)*cost/20
                            + w.get("latency",.2)*offset/24)
                          for rid,offset,c,cost in actions]
                keys = [rid+":general:"+str((hour+offset)%24) for rid,offset,c,cost in actions]
                a = rng.randrange(len(actions)) if rng.random()<epsilon else max(
                    range(len(actions)), key=lambda j: scores[j] + .05*policy["q"].get(keys[j], 0))
                old = policy["q"].get(keys[a], 0)
                policy["q"][keys[a]] = old + .2*(scores[a]-old)
                rewards.append(scores[a])
                baseline = min((action for action in actions if action[1]==0), key=lambda action:action[3])[2]
                reductions.append((baseline-actions[a][2])/baseline*100)
            curve_data.append({"episode": i+1, "reward": sum(rewards), "reduction": sum(reductions)/20, "epsilon": epsilon})
        policy["epsilon"] = .02
        persist()
    return {"curve": curve_data}
