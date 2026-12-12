#!/usr/bin/env bash
# Copyright 2026 allurx
# SPDX-License-Identifier: Apache-2.0

set -euo pipefail

publish_job="$1"
upload_step="$2"
source_directory="$3"
first_attempt=1

# GitHub 跳过整个 npm job 时，可能直接返回包含工作区表达式的原始名称。
npm_job=''
if [[ -n "${PACKAGE_DIRECTORY:-}" ]]; then
    case "$publish_job" in
        "Publish retained npm package ($PACKAGE_DIRECTORY)"|"Create npm GitHub Release ($PACKAGE_DIRECTORY)")
            npm_job="${publish_job%" ($PACKAGE_DIRECTORY)"}" ;;
    esac
fi

# 组件 tag 可能在前一次验证失败后的重试中才创建，只检查该 tag 创建后的上传记录。
annotation="$(git -C "$source_directory" for-each-ref --format='%(contents)' "refs/tags/$RELEASE_TAG")"
created_attempt="$(sed -n 's/^Created in attempt: //p' <<< "$annotation")"
if grep -Fxq "Workflow run: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" <<< "$annotation" \
    && [[ "$created_attempt" =~ ^[1-9][0-9]*$ ]] && (( created_attempt <= GITHUB_RUN_ATTEMPT )); then
    first_attempt="$created_attempt"
fi

for ((attempt = first_attempt; attempt < GITHUB_RUN_ATTEMPT; attempt++)); do
    if ! gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$attempt/jobs" --paginate |
        jq -se --arg job "$publish_job" --arg step "$upload_step" --arg npm "$npm_job" '
            def named($name): .name == $name or (.name | endswith(" / " + $name));
            [.[].jobs[]] as $jobs
            | if $npm != "" and any($jobs[]; named($npm + " (${{ inputs.workspace }})")) then
                # 未展开的工作区仅在同类 job 唯一且整个 job 明确跳过时才无歧义。
                [$jobs[] | select(.name | startswith($npm + " (") or contains(" / " + $npm + " ("))]
                | length == 1 and .[0].conclusion == "skipped"
              else
                [$jobs[] | select(named($job))]
                | length == 1 and (.[0].conclusion == "skipped"
                    or ([.[0].steps[]? | select(.name == $step)]
                        | length == 1 and .[0].conclusion == "skipped"))
              end
        '; then
        echo 'A previous upload was entered or cannot be ruled out. Recover the retained artifact and inspect the original publication; do not rebuild or upload again.' >&2
        exit 1
    fi
done
