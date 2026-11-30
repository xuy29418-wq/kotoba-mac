"""Build and verify the Apple Silicon release disk image."""
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "Kotoba-v1.0.0-macOS.dmg"

def run(*args):
    subprocess.run(args, check=True)

def main():
    run(sys.executable, ROOT / "scripts/build.py")
    dest = ROOT / "dist"
    dest.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as work:
        work = Path(work)
        stage = work / "volume"
        stage.mkdir()
        shutil.copytree(ROOT / "build/Kotoba.app", stage / "Kotoba.app", symlinks=True)
        (stage / "Applications").symlink_to("/Applications")
        image = work / NAME
        mount = work / "mount"
        mount.mkdir()
        modern = subprocess.run(["diskutil", "image", "create", "from", "--help"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        if modern:
            run("diskutil", "image", "create", "from", "--volumeName", "Kotoba", "--format", "UDZO", stage, image)
            attach = ["diskutil", "image", "attach", "--readOnly", "--nobrowse", "--mountPoint"]
            detach = ["diskutil", "eject"]
        else:
            run("hdiutil", "create", "-fs", "HFS+", "-volname", "Kotoba", "-format", "UDZO", "-srcfolder", stage, image)
            attach = ["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint"]
            detach = ["hdiutil", "detach"]
        run("hdiutil", "verify", image)
        run(*attach, mount, image)
        try:
            if not os.path.ismount(mount):
                raise RuntimeError("Image did not mount at the requested directory")
            if os.readlink(mount / "Applications") != "/Applications":
                raise RuntimeError("Applications link did not verify")
            run("codesign", "--verify", "--deep", "--strict", mount / "Kotoba.app")
            web = mount / "Kotoba.app/Contents/Resources/Web"
            for source in (ROOT / "Web").rglob("*"):
                if source.is_file() and source.name != ".DS_Store":
                    if source.read_bytes() != (web / source.relative_to(ROOT / "Web")).read_bytes():
                        raise RuntimeError(f"Packaged Web asset differs: {source.name}")
            app = mount / "Kotoba.app/Contents/MacOS/Kotoba"
            if not os.access(app, os.X_OK):
                raise RuntimeError("Missing app executable")
        finally:
            run(*detach, mount)
        digest = hashlib.sha256(image.read_bytes()).hexdigest()
        (work / (NAME + ".sha256")).write_text(f"{digest}  {NAME}\n")
        for name in (NAME, NAME + ".sha256"):
            (work / name).replace(dest / name)
        print(f"{digest}  {NAME}")

if __name__ == "__main__":
    main()
