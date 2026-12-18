#!/usr/bin/env bash
# Scope the user namespace grant to this ephemeral hosted job, never change host sysctls.
set -euo pipefail
image=$1
docker pull "$image"
owner=$(id -u):$(id -g)
profile="wavepilot-ll-$$"
policy=$(mktemp)
loaded=0
cleanup() {
  sudo chown -R "$owner" ll-project || true
  if [[ $loaded == 1 ]]; then sudo apparmor_parser -R "$policy"; fi
  rm -f "$policy"
}
trap cleanup EXIT
uid=$(docker run --rm --entrypoint id "$image" -u)
sudo chown -R "$uid" ll-project
args=(--rm --privileged -v "$PWD/ll-project:/work" -w /work --entrypoint /bin/bash)
probe() {
  docker run "${args[@]}" "$image" -ec '
    id
    cat /proc/self/attr/current || true
    command -v unshare
    unshare -Ur -m true
  '
}
if ! probe; then
  if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0) != 1 ]]; then
    echo "::error::Container cannot create user/mount namespace. Check runner support and user.max_user_namespaces."
    exit 1
  fi
  printf 'abi <abi/4.0>,\nprofile %s flags=(unconfined) {\n  userns,\n}\n' "$profile" > "$policy"
  sudo apparmor_parser -a "$policy"
  loaded=1
  args+=(--security-opt "apparmor=$profile")
  probe
fi
docker run "${args[@]}" "$image" -ec '
  export LANG=C.UTF-8 LC_ALL=C.UTF-8
  set -o pipefail
  log=$(mktemp)
  if ! ll-builder build 2>&1 | tee "$log"; then
    if grep -Eq "apt: command not found|failed to pull develop module" "$log"; then
      echo "::error::Linglong base develop module/apt missing. Check the base version for this architecture."
    fi
    exit 1
  fi
  if grep -Fq "apt: command not found" "$log"; then
    echo "::error::Linglong could not install runtime libraries."
    exit 1
  fi
  ll-builder export
'
