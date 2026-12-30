#!/usr/bin/env bash
# Commits the AI voice model in portions. GitHub ends pushes of many hundred megabytes
# with HTTP 408. model.json comes last: until then the model counts as incomplete and
# the next run finishes it.
set -euo pipefail
model=src-tauri/voice/model
limit=${LIMIT:-120000000}
message=${1:?commit message}
git config http.postBuffer 157286400
send(){
  git diff --cached --quiet && return
  git commit -q -m "$message"
  for wait in 5 20 60 0; do
    if git push -q origin HEAD; then return; fi
    [[ "$wait" = 0 ]] && exit 1
    sleep "$wait"
    git pull -q --rebase --autostash || true # someone else was faster
  done
}
size=0
while IFS= read -r -d '' file; do
  bytes=$(stat -c %s "$file")
  if (( size && size+bytes>limit )); then send; size=0; fi
  git add -- "$file"
  size=$((size+bytes))
done < <(git ls-files -z --others --modified --exclude-standard -- "$model" | sort -zu | while IFS= read -r -d '' f; do [[ -f "$f" ]] && printf '%s\0' "$f" || true; done)
send
git add -A -- "$model" src-tauri/voice/model.json
send
echo "The model is in the repository · $(git ls-files -- "$model" | wc -l) files"
