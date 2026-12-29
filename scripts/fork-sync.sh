#!/usr/bin/env bash
# Keeps this fork's main branch (`fork/main`) merged with an upstream branch, without a person in the common case.
# Each run does one step and exits, so a timer can call it every few minutes:
#   1. merge the upstream into `sync/auto` and start fork-check.yml on it (once a day);
#   2. once that check passes, fast-forward `fork/main` to it;
#   3. on a real conflict or a failed check, start one agent thread and wait for `fork/main` to move.
# Runs on a host, not in Actions: GITHUB_TOKEN cannot push commits that change workflows.
#
#   fork-sync.sh <work-dir>     a clone or worktree used by nothing else; it is reset on every run
#
# Needs `gh` signed in with the workflow scope, git, node, pnpm and python3.
#   FORK_REPO     the fork (MusiCode1/t3code)
#   FORK_BRANCH   the fork's main branch (fork/main)
#   UPSTREAM_URL  what to merge (ttv20/t3code), branch UPSTREAM_BRANCH (patched)
#   REPORT        command that receives the agent's task on stdin; without it the task is printed
set -euo pipefail

work=${1:?usage: fork-sync.sh <work-dir>}
repo=${FORK_REPO:-MusiCode1/t3code}
fork_branch=${FORK_BRANCH:-fork/main}
upstream=${UPSTREAM_URL:-https://github.com/ttv20/t3code.git}
branch=${UPSTREAM_BRANCH:-patched}
fork_url=https://github.com/$repo.git
state=${XDG_STATE_HOME:-$HOME/.local/state}/fork-sync
mkdir -p "$state"
exec 9> "$state/lock"
flock -n 9 || exit 0
cd "$work"

GH_TOKEN=${GH_TOKEN:-$(gh auth token --user "${repo%%/*}")}
export GH_TOKEN
git() {
  command git -c core.hooksPath=/dev/null -c credential.helper= \
    -c credential.helper='!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' "$@"
}

report() { # report <key> <text>: once per key
  if [ "$(cat "$state/reported" 2> /dev/null)" = "$1" ]; then return; fi
  if [ -n "${REPORT:-}" ]; then printf '%s\n' "$2" | bash -c "$REPORT"; else printf '%s\n' "$2"; fi
  echo "$1" > "$state/reported"
}

git fetch -q --no-tags "$fork_url" "+$fork_branch:refs/fork-sync/main"
git fetch -q --no-tags "$upstream" "+$branch:refs/fork-sync/upstream"
main_sha=$(git rev-parse refs/fork-sync/main)
incoming=$(git rev-parse refs/fork-sync/upstream)
candidate=""
if git fetch -q --no-tags "$fork_url" +sync/auto:refs/fork-sync/auto 2> /dev/null; then
  candidate=$(git rev-parse refs/fork-sync/auto)
fi

# A candidate counts only while it still contains everything in `$fork_branch`.
if [ -n "$candidate" ] && [ "$candidate" != "$main_sha" ] \
  && git merge-base --is-ancestor "$main_sha" "$candidate"; then
  run=$(gh run list --repo "$repo" --workflow fork-check.yml --event workflow_dispatch --limit 50 \
    --json displayTitle,status,conclusion,url \
    --jq "[.[] | select(.displayTitle | startswith(\"Check $candidate against\"))][0] // empty | [.status, .conclusion, .url] | join(\" \")")
  read -r status conclusion url <<< "${run:-none none none}"
  if [ "$status" = none ]; then
    base=$(git merge-base "$candidate" "$incoming")
    gh workflow run fork-check.yml --repo "$repo" --ref "$fork_branch" -f ref="$candidate" -f base="$base" -f full_tests=true
    echo "Started the check of $candidate"
  elif [ "$status" != completed ]; then
    echo "The check of $candidate is $status"
  elif [ "$conclusion" = success ]; then
    # Refused unless it is a fast-forward, so nothing pushed meanwhile is lost.
    git push -q "$fork_url" "$candidate:refs/heads/$fork_branch"
    echo "Moved $fork_branch to $candidate"
  else
    report "$candidate" "The automatic sync of $repo merged the upstream into sync/auto ($candidate), but its check ended with $conclusion: $url

Find what the merge broke, fix it on sync/auto and push. The next timer run checks the new commit and moves $fork_branch when the check passes. Do not push $fork_branch yourself."
  fi
  exit 0
fi

identify() {
  git config user.name > /dev/null || git config user.name "fork-sync"
  git config user.email > /dev/null || git config user.email "fork-sync@users.noreply.github.com"
}
clean() {
  git merge --abort 2> /dev/null || true
  git reset -q --hard
  git clean -qfd
}

# `$fork_branch` moved under an unfinished candidate: carry it over, so that conflicts resolved there
# are not resolved again. When that conflicts too, start over from `$fork_branch`.
if [ -n "$candidate" ] && ! git merge-base --is-ancestor "$candidate" "$main_sha"; then
  clean
  identify
  git checkout -q --detach "$candidate"
  if git merge -q --no-ff -m "chore: merge $fork_branch ($(git rev-parse --short "$main_sha")) into sync/auto" "$main_sha" > /dev/null 2>&1; then
    git push -q "$fork_url" HEAD:refs/heads/sync/auto
    echo "Merged $fork_branch into sync/auto ($(git rev-parse HEAD)); the next run starts its check"
    exit 0
  fi
fi

if git merge-base --is-ancestor "$incoming" "$main_sha"; then
  echo "$fork_branch already contains $incoming"
  exit 0
fi
# An agent is resolving an earlier merge; it ends by pushing sync/auto, or by `$fork_branch` moving.
if [ "$(cat "$state/reported" 2> /dev/null)" = "conflict $main_sha" ]; then
  echo "Waiting for the reported conflict on $main_sha"
  exit 0
fi
today=$(date +%F)
if [ "$(cat "$state/merged-on" 2> /dev/null)" = "$today $main_sha" ]; then exit 0; fi

clean
identify
git checkout -q --detach "$main_sha"
# From `$fork_branch`, not from the merge: the incoming side must not change what resolves it.
tool=$(mktemp)
trap 'rm -f "$tool"' EXIT
git show "$main_sha:scripts/fork-merge.py" > "$tool"

git merge -q --no-commit --no-ff "$incoming" > /dev/null 2>&1 || true
git rev-parse -q --verify MERGE_HEAD > /dev/null || { echo "The merge did not start" >&2; exit 1; }
if git ls-files -u -- pnpm-lock.yaml | grep -q .; then
  git checkout -q --theirs -- pnpm-lock.yaml
  lock=yes
fi
python3 -I "$tool" --modules
if [ "${lock:-}" = yes ] && ! git ls-files -u -- '*package.json' pnpm-workspace.yaml | grep -q .; then
  pnpm install --lockfile-only --ignore-scripts > /dev/null
  git add -- pnpm-lock.yaml
fi
left=$(git diff --name-only --diff-filter=U)
echo "$today $main_sha" > "$state/merged-on"
if [ -n "$left" ]; then
  git merge --abort
  report "conflict $main_sha" "The automatic sync of $repo cannot merge the upstream commit $incoming (branch $branch of $upstream) into $fork_branch ($main_sha). These files conflict in ways scripts/fork-merge.py does not resolve:

$(printf '%s\n' "$left" | sed 's/^/- /')

In a new worktree from $fork_branch: merge that commit with --no-commit, run python3 -I scripts/fork-merge.py --modules, and resolve the files above by hand, keeping both what the upstream changed and what the fork adds. Also look for changes Git merged without a conflict but wrongly: type check the packages you touched and run the tests next to the files. When a conflict comes from fork code inside an upstream file, move that code to its own module as part of the resolution. Commit the merge with a message that starts with \"chore: merge ttv20/t3code\" (scripts/fork-footprint.py looks for it) and push it to sync/auto (never to $fork_branch). The next timer run checks it on GitHub and moves $fork_branch when the check passes."
  exit 0
fi
git commit -q -m "chore: merge ${upstream##*github.com/} $branch ($(git rev-parse --short "$incoming"))"
git push -q --force-with-lease="sync/auto:$candidate" "$fork_url" HEAD:refs/heads/sync/auto
echo "Merged $incoming into sync/auto ($(git rev-parse HEAD)); the next run starts its check"
