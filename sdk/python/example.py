from jinxi_sdk import JinxiClient

client = JinxiClient("http://127.0.0.1:3000", timeout=300)
result = client.analyze("knee.dcm", body_region="knee", clinical_context="Pain after fall")
print(result["run_id"], result["analysis_status"])
print(client.trace(result["run_id"])["object_count"])
