#!/usr/bin/env bash
# Sets up a folder to make review videos in: setup.sh <folder>. Downloads about 400 MB, all of it inside that folder.
# Needs python3 (3.10 to 3.13), node, npm and ffmpeg. The voice runs on this machine, so no script leaves it.
set -euo pipefail

kit="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1/assets" && cd "$1"

[ -x venv/bin/python ] || python3 -m venv venv
venv/bin/pip install --quiet kokoro-onnx==0.7.0 soundfile==0.14.0 pygments==2.21.1

models=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
# Downloaded under another name first, so an interrupted download is never taken for a finished one.
download() { [ -f "$2" ] || { curl -fsSL --retry 3 -o "$2.part" "$models/$1" && mv "$2.part" "$2"; }; }
download kokoro-v1.0.onnx kokoro.onnx
download voices-v1.0.bin voices.bin
sha256sum --check --quiet <<'SUMS'
7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  kokoro.onnx
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices.bin
SUMS

# Without --prefix, npm installs into a parent folder that has packages of its own, and removes some of them.
npm install --prefix "$PWD" --silent --no-save --no-package-lock gsap@3.15.0 @fontsource-variable/inter@5 @fontsource/jetbrains-mono@5
cp node_modules/gsap/dist/gsap.min.js \
  node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2 \
  node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-{400,700}-normal.woff2 assets/

cp "$kit/kit.py" "$kit/frames.js" "$kit/render.sh" .
echo "Ready. Write a script like $kit/example.py in $PWD and run it with venv/bin/python."
