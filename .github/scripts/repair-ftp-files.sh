#!/usr/bin/env bash
# Re-uploads any file on the InfinityFree server whose size differs from the repository copy
# (for example 0-byte or truncated files left by an interrupted FTP upload).
# Compares sizes only (--ignore-time), so unchanged files are not transferred again.
set -euo pipefail

: "${FTP_SERVER:?missing FTP_SERVER}"
: "${FTP_USER:?missing FTP_USER}"
: "${FTP_PASS:?missing FTP_PASS}"
: "${REMOTE_DIR:?missing REMOTE_DIR}"

if ! command -v lftp >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq lftp
fi

cd "${GITHUB_WORKSPACE:-$(pwd)}"
LOG=$(mktemp)

for attempt in 1 2 3; do
  echo "Repair pass, attempt ${attempt}"
  if lftp -c "
    set ftp:passive-mode true
    set ftp:ssl-allow no
    set net:timeout 30
    set net:max-retries 3
    set net:reconnect-interval-base 5
    open -u '${FTP_USER}','${FTP_PASS}' ftp://${FTP_SERVER}
    mirror --reverse --ignore-time --verbose=1 \
      --exclude-glob .git --exclude-glob .git* --exclude-glob .github \
      --exclude-glob docs --exclude-glob api --exclude-glob storage \
      --exclude-glob '*.md' \
      ./ '${REMOTE_DIR}'
    quit
  " 2>&1 | tee "$LOG"; then
    if grep -qi "^\(Transferring\|Uploading\|mirror:\)" "$LOG"; then
      echo "Repaired files:"; grep -i "Transferring\|Uploading" "$LOG" | head -200 || true
    else
      echo "No size mismatches found."
    fi
    rm -f "$LOG"
    exit 0
  fi
  echo "Repair pass failed on attempt ${attempt}; retrying in 20 seconds."
  sleep 20
done

rm -f "$LOG"
echo "::error::Could not verify or repair the uploaded files after 3 attempts."
exit 1
