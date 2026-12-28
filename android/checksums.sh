#!/usr/bin/env bash
# Writes gradle/verification-metadata.xml anew: the SHA-256 of every file that the build fetches, plugins included. Gradle refuses any other
# (docs/developer.md, "The Android app"). From nothing each time, so that nothing old stays in it. Needs dist/ and a Gradle that has fetched
# nothing yet: .github/workflows/android-checksums.yml runs it so.
set -euo pipefail
cd "$(dirname "$0")"
file=gradle/verification-metadata.xml
old=$(mktemp)
trap 'rm -f "$old"' EXIT
cp "$file" "$old"
cat > "$file" << 'XML'
<?xml version="1.0" encoding="UTF-8"?>
<verification-metadata xmlns="https://schema.gradle.org/dependency-verification" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="https://schema.gradle.org/dependency-verification https://schema.gradle.org/dependency-verification/dependency-verification-1.3.xsd">
   <configuration>
      <verify-metadata>true</verify-metadata>
      <verify-signatures>false</verify-signatures>
      <trusted-artifacts>
         <trust file=".*-javadoc[.]jar" regex="true"/>
         <trust file=".*-sources[.]jar" regex="true"/>
      </trusted-artifacts>
   </configuration>
   <components/>
</verification-metadata>
XML
# all that CI and a release build
./gradlew --no-daemon --no-build-cache -Pmote.unsigned=true --write-verification-metadata sha256 \
  :core:test :updater:test :core:koverLog :updater:koverLog :core:koverVerify :updater:koverVerify \
  lintGithubDebug lintPlayDebug lintGithubRelease lintPlayRelease \
  assembleGithubDebug assemblePlayDebug assembleGithubRelease assemblePlayRelease assembleGithubDebugAndroidTest

# One tool is another file on each system, and Gradle saw only this one's.
aapt2=$(sed -n 's/.*<component group="com.android.tools.build" name="aapt2" version="\([^"]*\)">.*/\1/p' "$file")
[ "$(wc -l <<< "$aapt2")" = 1 ] && [ -n "$aapt2" ]
for os in windows osx; do
  jar="aapt2-$aapt2-$os.jar"
  curl -fsSL --proto '=https' -o "$jar" "https://dl.google.com/dl/android/maven2/com/android/tools/build/aapt2/$aapt2/$jar"
  sum=$(sha256sum "$jar" | cut -d' ' -f1)
  rm "$jar"
  sed -i "s|.*<component group=\"com.android.tools.build\" name=\"aapt2\" version=.*|&\n         <artifact name=\"$jar\">\n            <sha256 value=\"$sum\" origin=\"android/checksums.sh\"/>\n         </artifact>|" "$file"
done
for os in linux windows osx; do grep -q "\"aapt2-$aapt2-$os.jar\"" "$file"; done
echo "$(grep -c '<sha256 ' "$file") checksums"
# the same version with other contents is no update: the old list comes back
node ../scripts/gradle-checksums.mjs "$old" "$file" || { cp "$old" "$file"; exit 1; }
