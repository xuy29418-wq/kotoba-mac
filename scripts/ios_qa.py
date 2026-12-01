"""Run the isolated iPhone tests and capture the display. Enable the simulator software keyboard for the dictation screenshot."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
import zipfile
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = "org.kotoba.ios"
CHECKS = ["imports", "interactions", "round2-interactions", "bookshelf-management", "photos", "files", "reader-files", "share-deck", "share-backup", "resume-write", "resume-read"]
SCREENS = ["r2-home", "r2-deck-detail", "r2-study-focus", "r2-dictation", "r2-session-summary", "r2-light"]


def simctl(*args):
    return subprocess.check_output(["xcrun", "simctl", *map(str, args)], text=True).strip()


def prepare_fixtures(folder):
    folder.mkdir(exist_ok=True)
    for name in ("legacy.apkg", "modern.apkg"):
        shutil.copyfile(ROOT / "Tests/Fixtures" / name, folder / name)
    with zipfile.ZipFile(folder / "test.docx", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", '<document><p>春の朝</p></document>')
    with zipfile.ZipFile(folder / "test.epub", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("META-INF/container.xml", '<container><rootfile full-path="book.opf"/></container>')
        archive.writestr("book.opf", '<package><item id="a" href="a.xhtml"/><itemref idref="a"/></package>')
        archive.writestr("a.xhtml", '<html><body><p>A spring morning.</p></body></html>')


def capture_keyboard(args):
    # A trusted tap is required to open the iOS software keyboard, even when JS has focus.
    with tempfile.TemporaryDirectory() as directory:
        result = Path(directory) / "keyboard.xcresult"
        attachments = Path(directory) / "attachments"
        subprocess.run(["xcodebuild", "test", "-project", ROOT / "ios/Kotoba.xcodeproj", "-scheme", "TouchTests", "-configuration", "Debug",
                        "-destination", f"id={args.device}", "-parallel-testing-enabled", "NO",
                        "-derivedDataPath", Path(directory) / "runner", "-resultBundlePath", result], check=True,
                       env={**os.environ, "TEST_RUNNER_KOTOBA_QA_COMPACT": str(int(args.compact))})
        subprocess.run(["xcrun", "xcresulttool", "export", "attachments", "--path", result, "--output-path", attachments,
                        "--filter", "r2-dictation*"], check=True)
        shot, = attachments.glob("*.png")
        shutil.copyfile(shot, args.output / "r2-dictation.png")


def run(args):
    simctl("bootstatus", args.device, "-b")
    simctl("install", args.device, args.app)
    container = Path(simctl("get_app_container", args.device, BUNDLE, "data"))
    marker = container / "tmp/ios-qa-marker.json"
    prepare_fixtures(container / "tmp/qa-inputs")
    args.output.mkdir(parents=True, exist_ok=True)
    run_id = str(uuid.uuid4())
    for scene in args.views:
        marker.unlink(missing_ok=True)
        extra = ["--ios-qa-compact"] if args.compact else []
        if scene.startswith("resume-"):
            extra += ["--qa-library", run_id]
        if scene == "r2-dictation":
            capture_keyboard(args)
        else:
            simctl("launch", "--terminate-running-process", args.device, BUNDLE, "--ios-qa", scene, *extra)
        deadline = time.monotonic() + 60
        while not marker.exists():
            if time.monotonic() > deadline:
                raise RuntimeError(f"Timed out waiting for {scene}")
            time.sleep(0.15)
        info = json.loads(marker.read_text())
        if info["scenario"] != scene or not info.get("ok"):
            raise RuntimeError(info)
        if scene in SCREENS or scene.startswith("r1-"):
            if info["header"]["y"] < info["safeTop"] or info["tabs"] and info["tabs"]["bottom"] > info["viewport"]["height"] - info["safeBottom"]:
                raise RuntimeError(f"Content outside safe area: {info}")
            if args.compact and info["viewport"] != {"width": 393, "height": 852}:
                raise RuntimeError(f"Incorrect compact viewport: {info}")
            if scene != "r2-dictation":
                simctl("io", args.device, "screenshot", args.output / f"{scene}.png")
        print(json.dumps(info, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", required=True, help="Simulator UDID")
    parser.add_argument("--app", required=True, type=Path, help="Built simulator .app")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--compact", action="store_true", help="Exercise a 393 × 852 WebView")
    parser.add_argument("views", nargs="*", default=[*CHECKS, *SCREENS])
    run(parser.parse_args())
