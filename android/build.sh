#!/bin/sh
# Builds sturqnet.apk without Gradle. Needs the Android SDK (PB dev container) and ../index.html.
set -e
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-/opt/android-sdk-linux}
BT=$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)
JAR=$SDK/platforms/android-34/android.jar
rm -rf out && mkdir -p out/assets out/cls
cp ../index.html out/assets/
"$BT"/aapt2 compile --dir res -o out/res.zip
"$BT"/aapt2 link -o out/u.apk -I "$JAR" --manifest AndroidManifest.xml -A out/assets out/res.zip
javac -nowarn -Xlint:-options --release 8 -cp "$JAR" -d out/cls src/com/sturq/sturqnet/*.java
(cd out/cls && jar cf ../c.jar .)
# d8 from build-tools 34.0.0 (R8 8.2.2-dev) dies with an NPE on these classes; R8 8.1.56 from cmdline-tools works
java -cp "$SDK"/cmdline-tools/latest/lib/r8.jar com.android.tools.r8.D8 --min-api 29 --lib "$JAR" --output out out/c.jar
(cd out && zip -q u.apk classes.dex)
"$BT"/zipalign -f 4 out/u.apk out/a.apk
[ -f key.jks ] || keytool -genkeypair -keystore key.jks -storepass sturqnet -keypass sturqnet -alias sturqnet \
  -keyalg RSA -keysize 2048 -validity 10000 -dname CN=sturq
"$BT"/apksigner sign --ks key.jks --ks-pass pass:sturqnet --out sturqnet.apk out/a.apk
"$BT"/apksigner verify sturqnet.apk && ls -l sturqnet.apk
