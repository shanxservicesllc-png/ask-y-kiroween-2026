"""Write test-related processes (node ui_check, chrome with a .test_tmp profile, asky servers) to .test_tmp/procs.txt."""
import subprocess
from pathlib import Path

out = subprocess.run(["powershell", "-NoProfile", "-Command",
                      "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ui_check|run_checks|asky.server|\\.test_tmp' } | "
                      "ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.Name, $_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)) }"],
                     capture_output=True, text=True, timeout=60)
Path(__file__).resolve().parent.parent.joinpath(".test_tmp", "procs.txt").write_text(out.stdout + out.stderr, encoding="utf-8")
