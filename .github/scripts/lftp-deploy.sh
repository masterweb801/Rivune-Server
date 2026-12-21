#!/usr/bin/env bash
# Deploys the repository to an FTP folder with lftp.
#
#   lftp-deploy.sh dryrun   list what would change; uploads and deletes nothing
#   lftp-deploy.sh deploy   upload every repository file, delete stale files (guarded)
#   lftp-deploy.sh verify   fail if any file on the server differs in size from the repository
#
# Protected server data is never uploaded over, never deleted, and aborts the run if lftp
# plans to touch it: storage/ (music, artwork, config, service account), public/artwork/,
# api/, docs/, .git and .github.
set -euo pipefail

MODE="${1:?usage: lftp-deploy.sh dryrun|deploy|verify}"
: "${FTP_SERVER:?missing FTP_SERVER}"
: "${FTP_USER:?missing FTP_USER}"
: "${FTP_PASS:?missing FTP_PASS}"
: "${REMOTE_DIR:?missing REMOTE_DIR}"
cd "${GITHUB_WORKSPACE:-$(pwd)}"

MAX_REMOVALS="${MAX_REMOVALS:-25}"
PARALLEL=1
WORK="$(mktemp -d)"
SCRIPT_FILE="$WORK/lftp.rc"
PUT_RC="$WORK/put.rc"
trap 'rm -rf "$WORK"' EXIT

# Excluded from uploads and deletes. Regex against the path relative to the deploy folder.
EXCLUDE_RE='^(\.git|\.github|docs|api|storage|public/artwork)(/|$)'

# Paths that must never be touched. A path component match in lftp's output aborts the run.
PROTECTED_RE='(^|[[:space:]`'"'"'"/])(\.git|\.github|docs|api|storage|artwork)(/|[[:space:]`'"'"'"]|$)'

if ! command -v lftp >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq lftp
fi

lftp_header() {
  # Connection settings plus open. Single quotes in the password are escaped for lftp.
  local password="${FTP_PASS//\'/\'\\\'\'}"
  cat <<RC
set ftp:passive-mode true
set ftp:ssl-allow no
set net:timeout 60
set net:max-retries 5
set net:reconnect-interval-base 5
set net:reconnect-interval-multiplier 1.5
open -u '${FTP_USER}','${password}' ftp://${FTP_SERVER}
RC
}

write_rc() {
  # $1 = extra mirror options. Used by dryrun and verify only (mirror plans, uploads nothing).
  {
    lftp_header
    cat <<RC
mirror --reverse --no-perms --verbose=1 --parallel=${PARALLEL} $1 \
  --exclude='${EXCLUDE_RE}' --exclude='(^|/)\.git' --exclude='\.md\$' \
  ./ '${REMOTE_DIR}'
bye
RC
  } > "$SCRIPT_FILE"
}

list_upload_files() {
  # Repository files that deploy uploads, relative to the deploy folder.
  find . -type f -print | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r p; do
    if printf '%s\n' "$p" | grep -E -q "$EXCLUDE_RE|(^|/)\.git(/|$)|\.md$"; then continue; fi
    printf '%s\n' "$p"
  done
}

collect_removals() {
  # $1 = mirror dry-run log. Stale remote files that deploy may delete, validated like uploads.
  local log="$1" p
  { grep -F 'Removing old file `' "$log" | sed -n "s/.*Removing old file \`\(.*\)'\$/\1/p" || true; } | while IFS= read -r p; do
    [ -n "$p" ] || continue
    if printf '%s\n' "$p" | grep -E -q "$EXCLUDE_RE|^/|\.\.|\.md$|(^|/)\.git(/|$)"; then
      echo "::warning::Not deleting ${p}: excluded path." >&2
      continue
    fi
    printf '%s\n' "$p"
  done
}

run_removals() {
  # $1 = removal list. Deletes each stale file in its own command; a missing file is not fatal.
  local rc="$WORK/rm.rc" log="$WORK/rm.log" p
  [ -s "$1" ] || return 0
  {
    lftp_header
    while IFS= read -r p; do
      [ -n "$p" ] && echo "rm '${REMOTE_DIR%/}/${p}'"
    done < "$1"
    echo "bye"
  } > "$rc"
  lftp -f "$rc" >"$log" 2>&1 || echo "::warning::Some stale files could not be deleted; see log below."
  cat "$log"
}

write_put_rc() {
  # $1 = upload list. One put per file; any failure stops the run so the whole attempt is retried.
  local dir p
  {
    lftp_header
    echo "set cmd:fail-exit yes"
    while IFS= read -r p; do
      dir=$(dirname "$p")
      if [ "$dir" != "." ]; then echo "mkdir -p '${REMOTE_DIR%/}/${dir}'"; fi
    done < "$1" | LC_ALL=C sort -u
    while IFS= read -r p; do
      echo "put '${p}' -o '${REMOTE_DIR%/}/${p}'"
    done < "$1"
    echo "bye"
  } > "$PUT_RC"
}

unlock_refused_files() {
  # $1 = log file. The server sometimes refuses to overwrite an existing file
  # ("553 Can't open that file: Permission denied (name)"). For each such repository file,
  # delete that one file (never an excluded or protected path) so the next attempt re-uploads it.
  local log="$1" name path target removed=0
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    # Find the repository path lftp was transferring when the failure happened.
    path=$(grep -F "Transferring file \`" "$log" | grep -F "/${name}'" -m1 | sed -n "s/.*Transferring file \`\(.*\)'.*/\1/p" || true)
    [ -n "$path" ] || path=$(grep -F "Transferring file \`${name}'" "$log" | head -1 | sed -n "s/.*Transferring file \`\(.*\)'.*/\1/p" || true)
    if [ -z "$path" ] || [ ! -f "$path" ]; then
      echo "::warning::Cannot locate repository path for refused file ${name}; not deleting anything."
      continue
    fi
    if printf '%s\n' "$path" | grep -E -q "$EXCLUDE_RE|^/|\.\.|\.md$"; then
      echo "::warning::Refused file ${path} is excluded from deploy; not deleting anything."
      continue
    fi
    target="${REMOTE_DIR%/}/${path}"
    echo "Server refused to overwrite ${path}; deleting that single file so it can be re-uploaded."
    timeout 120 lftp -c "set ftp:passive-mode true; set ftp:ssl-allow no; set net:timeout 60; open -u '${FTP_USER}','${FTP_PASS//\'/\'\\\'\'}' ftp://${FTP_SERVER}; rm '${target}'; bye" \
      || echo "::warning::Delete of ${target} failed; the next attempt will report it again."
    removed=$((removed + 1))
  done < <(grep -E "Access failed:.*Permission denied" "$log" | sed -n 's/.*(\([^()]*\))[[:space:]]*$/\1/p' | sort -u)
  [ "$removed" -gt 0 ]
}

run_lftp() {
  # $1 = log file. Retries whole runs: mirror skips files that already match.
  local attempt
  for attempt in 1 2 3; do
    if lftp -f "$SCRIPT_FILE" >"$1" 2>&1; then return 0; fi
    echo "lftp attempt ${attempt} failed; retrying in 15 seconds."
    if [ "$attempt" -lt 3 ]; then unlock_refused_files "$1" || true; fi
    sleep 15
  done
  echo "::error::lftp failed after 3 attempts. Last output:"
  tail -40 "$1"
  return 1
}

run_puts() {
  # $1 = log file. Each attempt re-puts every file; puts overwrite, so a retry is safe.
  local attempt
  for attempt in 1 2 3; do
    if lftp -f "$PUT_RC" >"$1" 2>&1; then return 0; fi
    echo "upload attempt ${attempt} failed; retrying in 15 seconds."
    sleep 15
  done
  echo "::error::Upload failed after 3 attempts. Last output:"
  tail -40 "$1"
  return 1
}

guard_paths() {
  # $1 = log file. Aborts if the planned work touches protected paths or deletes too much.
  local log="$1" bad removals
  bad=$(grep -E "$PROTECTED_RE" "$log" | grep -E -i "transferr|removing|making|upload|delet" || true)
  if [ -n "$bad" ]; then
    echo "::error::Refusing to continue: lftp would touch protected paths:"
    echo "$bad" | head -40
    return 1
  fi
  removals=$(grep -c -i "removing" "$log" || true)
  if [ "$removals" -gt "$MAX_REMOVALS" ]; then
    echo "::error::Refusing to continue: $removals files would be deleted (limit $MAX_REMOVALS)."
    return 1
  fi
  echo "Safety check passed: $removals deletion(s) planned, no protected paths touched."
}

case "$MODE" in
  dryrun)
    write_rc "--dry-run --delete --overwrite"
    run_lftp "$WORK/plan.log"
    cat "$WORK/plan.log"
    guard_paths "$WORK/plan.log"
    echo "Dry run finished. Files listed above would be uploaded or deleted."
    ;;
  deploy)
    # Plan stale files with a mirror dry run (uploads nothing), then delete them one at a time.
    write_rc "--dry-run --delete --overwrite"
    run_lftp "$WORK/plan.log"
    guard_paths "$WORK/plan.log"
    collect_removals "$WORK/plan.log" > "$WORK/removals.txt"
    run_removals "$WORK/removals.txt"
    # Upload each repository file with its own put.
    list_upload_files > "$WORK/files.txt"
    echo "Uploading $(wc -l < "$WORK/files.txt") files, one at a time."
    write_put_rc "$WORK/files.txt"
    run_puts "$WORK/put.log"
    cat "$WORK/put.log"
    echo "Deploy finished."
    ;;
  verify)
    # Size-only comparison: anything still listed differs from the repository or is missing.
    write_rc "--dry-run --delete --ignore-time"
    run_lftp "$WORK/verify.log"
    cat "$WORK/verify.log"
    guard_paths "$WORK/verify.log"
    pending=$(grep -c -i -E "transferr|making|removing" "$WORK/verify.log" || true)
    if [ "$pending" -ne 0 ]; then
      echo "::error::Verification failed: $pending file(s) or folder(s) still differ from the repository."
      exit 1
    fi
    echo "Verification passed: the server matches the repository by file size."
    ;;
  *)
    echo "Unknown mode: $MODE"; exit 2 ;;
esac
