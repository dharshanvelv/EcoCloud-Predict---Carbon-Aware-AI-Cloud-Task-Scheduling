# EcoCloud-Predict

A carbon-aware cloud scheduling simulator with a React dashboard, Express orchestration API, Prisma persistence and a FastAPI intelligence service. Regional values and historical outcomes are simulated. No real cloud resources are provisioned.

## Docker

Install Docker with Compose, then run

```sh
docker compose up --build
```

Open http://localhost:5173. API documentation for the intelligence service is at http://localhost:8000/docs. The API is at http://localhost:3000/api/v1. PostgreSQL and the learned policy persist in named volumes. The included database credentials are for local development only.

## Local development

Use Node.js 22 and Python 3.11 (Python 3.9 also works). Run each service in its own terminal from the repository root.

```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app:app --host 0.0.0.0 --port 8000
```

```powershell
cd backend
npm install
npm run setup
npm run dev
```

```powershell
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. On macOS/Linux use `python3 -m venv .venv` and `.venv/bin/python` for the Python commands.

The default database is SQLite at backend/prisma/dev.db. To use PostgreSQL, put a PostgreSQL connection URL in backend/.env as DATABASE_URL, then rerun `npm run setup`. Setup generates the appropriate Prisma client and synchronizes the schema. Use reviewed migrations for production deployments. Startup seeds seven regions, 48 hourly forecasts and 32 historical tasks when the database is empty.

## Operation

Submit a task from Schedule task, inspect its baseline comparison, and review decisions in Task queue. Completion accepts optional actualEnergyKwh, actualCarbonKg, actualCost and slaMet values. With no values, the simulator generates a small energy/carbon deviation. The minute cron advances scheduled tasks and records completion feedback. RL control runs simulated episodes and persists reward weights. The policy is stored at ai-service/policy.json by default; set POLICY_PATH to override it. Set AI_URL in the backend and API_URL in the Vite process to change service addresses.

The demand forecast fits a harmonic Ridge regression to synthetic observations. Carbon curves use a deterministic daily simulator. The scheduler evaluates feasible regional start times with weighted rewards and a learned Q adjustment. The baseline chooses the cheapest immediate placement. Results are estimates and can be worse than baseline. The current region model represents CPU capacity and a single simulated instance profile.

For external carbon data, set `CARBON_FORECAST_URL` in the AI service environment to a URL for your carbon-data adapter. The service sends a GET request with a `region` query parameter. The adapter should return `{"forecast":[{"timestamp":"2027-01-01T12:00:00Z","intensity":120}]}`, with intensity in gCO₂eq/kWh. An Electricity Maps or WattTime integration can be implemented behind this adapter. Missing points and unavailable adapters fall back to the simulator. The dashboard's persisted regional curves remain simulated, while scheduling and the demand forecast use the adapter when available.

Run the AI tests from ai-service with `.\.venv\Scripts\python.exe -m unittest test_app`.

## API

Under /api/v1, use GET /dashboard/summary, GET /regions, GET /regions/:id/forecast, PUT /regions/:id, POST /tasks, GET /tasks, POST /tasks/:id/complete, GET or PUT /rl/config, POST /rl/simulate and GET /analytics/comparison.

FastAPI exposes POST /ml/predict, /rl/schedule, /rl/feedback and /rl/simulate, plus GET /health.

## Verification

```sh
cd frontend
npm run build
```

Check http://localhost:3000/api/v1/health and http://localhost:8000/health after startup. This is a simulation deployment. Before exposing it publicly, add identity integration, deployment-specific access controls, managed secrets, migrations, observability and operational testing. The included setup does not implement production authentication or real cloud provisioning.
