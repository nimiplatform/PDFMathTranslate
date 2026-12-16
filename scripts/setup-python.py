"""Create the two upstream kernel environments in this development checkout."""

import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
if sys.version_info[:2] not in {(3, 11), (3, 12)}:
    raise SystemExit("Run setup-python.py with Python 3.11 or 3.12.")
submodule = root / "pdf2zh/kernel/PDFMathTranslate-next.git"
subprocess.run(
    ["git", "submodule", "update", "--init", "--", str(submodule.relative_to(root))],
    cwd=root,
    check=True,
)
for name, requirements in (
    ("python", ["-e", ".[ocr,ultrafast]", "pytest"]),
    ("precise-python", ["-c", "scripts/precise-constraints.txt", "-e", str(submodule)]),
):
    target = root / ".nimi/local" / name
    # Use venv's platform defaults so macOS can link the managed interpreter
    # to its original runtime libraries instead of copying the executable.
    subprocess.run([sys.executable, "-m", "venv", str(target)], check=True)
    python = target / (
        "Scripts/python.exe" if sys.platform == "win32" else "bin/python"
    )
    subprocess.run(
        [str(python), "-m", "pip", "install", *requirements], cwd=root, check=True
    )
