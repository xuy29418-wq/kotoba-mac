"""Build and ad-hoc sign the Apple Silicon Kotoba application bundle."""
import fcntl
import os
import tempfile
import plistlib
import shutil
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = (os.environ.get("KOTOBA_VERSION") or (ROOT / "VERSION").read_text(encoding="utf-8")).strip().lstrip("v") or "1.2.1"
BUILD = ROOT / "build"
BUILD.mkdir(exist_ok=True)
build_lock = (BUILD / ".build.lock").open("a")
fcntl.flock(build_lock, fcntl.LOCK_EX)
stage = tempfile.TemporaryDirectory(dir=BUILD)
APP = Path(stage.name) / "Kotoba.app"
CONTENTS = APP / "Contents"
RESOURCES = CONTENTS / "Resources"
MACOS = CONTENTS / "MacOS"

MACOS.mkdir(parents=True, exist_ok=True)
RESOURCES.mkdir(parents=True, exist_ok=True)
decoder = BUILD / "zstddeclib.o"
subprocess.run(["xcrun", "clang", "-target", "arm64-apple-macos13", "-O2", "-Werror", f"-ffile-prefix-map={ROOT}=.", "-c",
                ROOT / "Sources/Vendor/zstddeclib.c", "-o", decoder], check=True)
frameworks = ["AppKit", "WebKit", "PDFKit", "Vision", "Speech", "AVFoundation", "CoreServices", "NaturalLanguage", "Security", "Accelerate"]
subprocess.run([
    "xcrun", "swiftc", "-swift-version", "5", "-O", "-whole-module-optimization", "-warnings-as-errors",
    "-module-cache-path", str(Path(stage.name) / "module-cache"), "-file-prefix-map", f"{ROOT}=.", "-target", "arm64-apple-macosx13.0", "-lsqlite3", str(decoder),
    *(flag for framework in frameworks for flag in ("-framework", framework)),
    *sorted((ROOT / "Sources").glob("*.swift")), "-o", MACOS / "Kotoba",
], check=True)

# Rebuild the bundled web tree so removed frontend assets cannot survive a rebuild.
if (RESOURCES / "Web").exists():
    shutil.rmtree(RESOURCES / "Web")
shutil.copytree(ROOT / "Web", RESOURCES / "Web", ignore=shutil.ignore_patterns(".DS_Store"))
qa = ROOT / "Tests/qa.js"
if qa.exists():
    shutil.copy(qa, RESOURCES / "qa.js")
else:
    (RESOURCES / "qa.js").unlink(missing_ok=True)

fixtures = RESOURCES / "Fixtures"
fixtures.mkdir(exist_ok=True)
shutil.copytree(ROOT / "Tests/Fixtures", fixtures, dirs_exist_ok=True)
with zipfile.ZipFile(fixtures / 'test.epub', "w") as z:
    z.writestr('mimetype','application/epub+zip')
    z.writestr('META-INF/container.xml','<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
    z.writestr('OEBPS/content.opf','<package><manifest><item id="a" href="one.xhtml"/><item id="b" href="two.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>')
    z.writestr('OEBPS/one.xhtml','<html><head><title>第一章</title></head><body><p><ruby>傘<rt>かさ</rt></ruby>を閉じた。</p><script>NOT CONTENT</script></body></html>')
    z.writestr('OEBPS/two.xhtml','<html><head><title>第二章</title></head><body><p>明日は晴れる。</p></body></html>')
with zipfile.ZipFile(fixtures / 'test.docx', "w") as z:
    z.writestr('word/document.xml','<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>日语学习资料。</w:t></w:r></w:p></w:body></w:document>')
with zipfile.ZipFile(fixtures / 'unsafe.epub', "w") as z:
    z.writestr('../escape.txt','bad')
with zipfile.ZipFile(fixtures / 'encrypted.epub', "w") as z:
    z.writestr('META-INF/encryption.xml','<encryption/>')
(fixtures / 'test.md').write_text('# 第一课\n傘を閉じた。\n# 第二课\n本を読む。\n')

icon = ROOT / "Resources/AppIcon.icns"
if icon.exists():
    shutil.copy2(icon, RESOURCES / "AppIcon.icns")

plist = {
    "CFBundleName": "Kotoba",
    "CFBundleDisplayName": "Kotoba",
    "CFBundleIdentifier": "org.kotoba-mac.app",
    "CFBundleExecutable": "Kotoba",
    "CFBundleIconFile": "AppIcon",
    "CFBundlePackageType": "APPL",
    "CFBundleVersion": VERSION,
    "CFBundleShortVersionString": VERSION,
    "LSMinimumSystemVersion": "13.0",
    "NSHighResolutionCapable": True,
}
(CONTENTS / "Info.plist").write_bytes(plistlib.dumps(plist))
for resource in RESOURCES.rglob("*"):
    resource.chmod(0o755 if resource.is_dir() else 0o644)
subprocess.run(["codesign", "--force", "--deep", "--sign", "-", APP], check=True)
destination = BUILD / APP.name
if destination.exists():
    destination.rename(Path(stage.name) / "previous.app")
APP.rename(destination)
stage.cleanup()
print(destination)
