#!/bin/sh -e
# Desktop zips for Windows, Linux and macOS into dist/. Run from the repo root in node:22-alpine (downloads Electron once).
apk add -q zip
cp index.html desktop/ && cd desktop && npm i --no-audit --no-fund
for t in win32-x64 win32-arm64 linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
  npx electron-packager . sturqnet --platform=${t%-*} --arch=${t#*-} --icon=icon --out=../dist --overwrite --ignore='^/(build\.sh|icon\.svg|package-lock\.json)$'
done
cd ../dist && for d in sturqnet-*/; do rm -f "${d%/}.zip"; zip -qry "${d%/}.zip" "$d"; done
