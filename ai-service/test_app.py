import unittest
from fastapi.testclient import TestClient
import app

class IntelligenceTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app.app)
        self.task = {
            "cpu": 8, "memory": 32, "gpu": 0, "duration": 2,
            "deadline": "2099-01-01T00:00:00Z",
            "regions": [{"id": "test", "intensity": 100, "price": 0.2, "pue": 1.1, "capacity": 64}]
        }

    def test_forecast(self):
        response = self.client.post("/ml/predict", json=self.task)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["hours"]), 48)

    def test_schedule(self):
        response = self.client.post("/rl/schedule", json=self.task)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["decision"]["regionId"], "test")
        self.assertIn("baseline", response.json())

    def test_capacity(self):
        self.task["cpu"] = 128
        self.assertEqual(self.client.post("/rl/schedule", json=self.task).status_code, 422)

if __name__ == "__main__":
    unittest.main()
