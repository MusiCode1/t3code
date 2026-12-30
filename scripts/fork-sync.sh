#!/usr/bin/env bash
# Keeps this fork's main branch (`fork/main`) merged with an upstream branch, without a person in the common case.
# Each run does one step and exits, so a timer can call it every few minutes:
#   1. merge the upstream into `sync/auto` and start fork-check.yml on it;
#   2. once that check passes, fast-forward `fork/main` to it;
#   3. on a conflict or a failed check, report it and wait for a fix or new input.
# Runs on a host, not in Actions: GITHUB_TOKEN cannot push commits that change workflows.
#
#   fork-sync.sh <work-dir>     a clone or worktree used by nothing else; it is reset on every run
#
# Needs `gh` signed in with the workflow scope, git, jq, node, pnpm, python3 and curl.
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
main_ref=refs/heads/$fork_branch
auto_ref=refs/heads/sync/auto
if [ "$main_ref" = "$auto_ref" ]; then
  echo "FORK_BRANCH must differ from sync/auto" >&2
  exit 1
fi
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

scope=$(printf '%s\n' "$repo" "$fork_branch" "$upstream" "$branch" | git hash-object --stdin)
state=$state/$scope
mkdir -p "$state/runs" "$state/reports"

report() {
  if [ -f "$state/reports/$1" ]; then return; fi
  if [ -n "${REPORT:-}" ]; then printf '%s\n' "$2" | bash -c "$REPORT"; else printf '%s\n' "$2"; fi
  touch "$state/reports/$1"
}

fork_refs() {
  git ls-remote --refs --sort=refname "$fork_url" "$main_ref" "$auto_ref"
}

expected_refs=$(fork_refs)
main_sha=$(awk -v ref="$main_ref" '$2 == ref { print $1 }' <<< "$expected_refs")
candidate=$(awk -v ref="$auto_ref" '$2 == ref { print $1 }' <<< "$expected_refs")
if [ -z "$main_sha" ]; then
  echo "Could not find $main_ref on $repo" >&2
  exit 1
fi
git fetch -q --no-tags "$fork_url" "$main_sha" ${candidate:+"$candidate"}
git fetch -q --no-tags "$upstream" "refs/heads/$branch"
incoming=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
pair=$main_sha-$incoming

push_if_unchanged() {
  local current_refs
  current_refs=$(fork_refs)
  if [ "$current_refs" != "$expected_refs" ]; then
    echo "$fork_branch or sync/auto moved during sync; retrying on the next timer run" >&2
    exit 0
  fi
  git push -q "$fork_url" "$1:$2"
}

# The candidate must contain both tips so the upstream SHA is also its exact comparison base.
if [ -n "$candidate" ] && [ "$candidate" != "$main_sha" ] \
  && git merge-base --is-ancestor "$main_sha" "$candidate" \
  && git merge-base --is-ancestor "$incoming" "$candidate"; then
  base=$incoming
  check_file=$state/runs/$pair-$candidate-full
  if [ ! -f "$check_file" ]; then
    # This API version returns the ID of the run created by the dispatch.
    run_id=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' \
      "repos/$repo/actions/workflows/fork-check.yml/dispatches" \
      -f ref="$fork_branch" -f "inputs[ref]=$candidate" -f "inputs[base]=$base" \
      -f 'inputs[full_tests]=true' --jq '.workflow_run_id')
    if [[ ! "$run_id" =~ ^[1-9][0-9]*$ ]]; then
      echo "GitHub did not return a workflow run ID for $candidate" >&2
      exit 1
    fi
    printf '%s\n' "$run_id" > "$check_file.tmp"
    mv -f -- "$check_file.tmp" "$check_file"
    echo "Started the check of $candidate (run $run_id)"
    exit 0
  fi

  run_id=$(cat "$check_file")
  if [[ ! "$run_id" =~ ^[1-9][0-9]*$ ]]; then
    echo "Invalid saved workflow run ID for $candidate" >&2
    exit 1
  fi
  run_api=repos/$repo/actions/runs/$run_id
  url=https://github.com/$repo/actions/runs/$run_id
  run=$(gh api "$run_api")
  title="fork-check ref=$candidate base=$base full_tests=true"
  check_problem=""
  if ! jq -e --arg id "$run_id" --arg title "$title" --arg branch "$fork_branch" --arg main "$main_sha" '
    (.id | tostring) == $id and .display_title == $title and .event == "workflow_dispatch"
    and (.path | split("@")[0]) == ".github/workflows/fork-check.yml"
    and .head_branch == $branch and .head_sha == $main
  ' <<< "$run" > /dev/null; then
    check_problem="the run metadata does not match the candidate, base, full-test mode and workflow revision"
  elif [ "$(jq -r '.status' <<< "$run")" != completed ]; then
    echo "The check of $candidate is pending (run $run_id)"
    exit 0
  elif [ "$(jq -r '.conclusion' <<< "$run")" != success ]; then
    check_problem="the run ended with $(jq -r '.conclusion' <<< "$run")"
  else
    attempt=$(jq -er '.run_attempt | select(type == "number" and . >= 1 and floor == .)' <<< "$run")
    jobs=$(gh api --paginate "$run_api/attempts/$attempt/jobs?per_page=100")
    missing_jobs=$(jq -sr '
      [.[].jobs[]] as $jobs
      | ["check:changed", "bun_aot", (range(1; 9) | "Tests \(.)/8")][] as $name
      | [$jobs[] | select(.name == $name)]
      | select(length != 1 or .[0].status != "completed" or .[0].conclusion != "success")
      | $name
    ' <<< "$jobs")
    if [ -n "$missing_jobs" ]; then
      check_problem="these required jobs did not each succeed:
$missing_jobs"
    fi
  fi
  if [ -n "$check_problem" ]; then
    report "$pair-check-$run_id" "The automatic sync of $repo cannot promote sync/auto ($candidate) because $check_problem.

$url

Investigate the full run, then rerun all its jobs or push a fix on sync/auto. The timer only moves $fork_branch after a verified check."
  else
    push_if_unchanged "$candidate" "$main_ref"
    echo "Moved $fork_branch to $candidate"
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

start=$main_sha
if [ -n "$candidate" ] && ! git merge-base --is-ancestor "$candidate" "$main_sha"; then
  start=$candidate
fi
if [ "$start" = "$main_sha" ] && git merge-base --is-ancestor "$incoming" "$main_sha"; then
  echo "$fork_branch already contains $incoming"
  exit 0
fi
if [ -f "$state/reports/$pair-merge" ]; then
  echo "Waiting for resolution of the merge between $main_sha and $incoming"
  exit 0
fi

stop_merge() {
  clean
  report "$pair-merge" "The automatic sync of $repo could not integrate upstream commit $incoming (branch $branch of $upstream) with $fork_branch ($main_sha).

$1

Resolve the merge in a separate worktree starting from $start. Integrate both tips and preserve the existing sync/auto history. Use python3 -I scripts/fork-merge.py --modules from $fork_branch for the upstream merge, inspect the result, and resolve outstanding conflicts by hand. On the merge with $incoming as its second parent, include the trailer \"Fork-Upstream: $incoming\". Push to sync/auto. The timer runs the check before moving $fork_branch."
  exit 0
}

clean
identify
git checkout -q --detach "$start"
if ! git merge-base --is-ancestor "$main_sha" HEAD; then
  if ! details=$(git merge -q --no-ff -m "chore: merge $fork_branch ($(git rev-parse --short "$main_sha")) into sync/auto" "$main_sha" 2>&1); then
    stop_merge "Merging $fork_branch into the existing sync/auto ($candidate) failed:
$details"
  fi
fi
if ! git merge-base --is-ancestor "$incoming" HEAD; then
  # Read the resolver from $fork_branch before integrating upstream.
  tool=$(mktemp)
  trap 'rm -f "$tool"' EXIT
  git show "$main_sha:scripts/fork-merge.py" > "$tool"

  if ! details=$(git merge -q --no-commit --no-ff "$incoming" 2>&1) \
    && [ -z "$(git ls-files -u)" ]; then
    stop_merge "The upstream merge failed:
$details"
  fi
  if [ "$(git rev-parse -q --verify MERGE_HEAD)" != "$incoming" ]; then
    stop_merge "The upstream merge did not start:
$details"
  fi
  lock=$(git ls-files -u -- pnpm-lock.yaml)
  if [ -n "$lock" ]; then
    git checkout -q --theirs -- pnpm-lock.yaml
  fi
  if ! details=$(python3 -I "$tool" --modules 2>&1); then
    stop_merge "scripts/fork-merge.py failed:
$details"
  fi
  if [ -n "$lock" ] && [ -z "$(git ls-files -u -- '*package.json' pnpm-workspace.yaml)" ]; then
    if ! details=$(pnpm install --lockfile-only --ignore-scripts 2>&1); then
      stop_merge "Generating pnpm-lock.yaml failed:
$details"
    fi
    git add -- pnpm-lock.yaml
  fi
  left=$(git diff --name-only --diff-filter=U)
  if [ -n "$left" ]; then
    stop_merge "These files still conflict:
$left"
  fi
  git commit -q -m "chore: merge ${upstream##*github.com/} $branch ($(git rev-parse --short "$incoming"))" \
    -m "Fork-Upstream: $incoming"
fi

next=$(git rev-parse HEAD)
if [ -n "$candidate" ] && ! git merge-base --is-ancestor "$candidate" "$next"; then
  echo "Refusing to replace sync/auto ($candidate) with $next" >&2
  exit 1
fi
push_if_unchanged "$next" "$auto_ref"
echo "Prepared sync/auto ($next) for $incoming; the next run starts its check"
