#!/bin/sh
#
# Render the no-JavaScript emergency block from the deployment's own configuration, then serve.
#
# WHY THIS EXISTS: `index.html` carries a <noscript> block for the one browser state in which the
# app's JavaScript cannot run — and with JavaScript dead, `GET /v1/emergency-numbers` cannot be
# called, so the digits the block used to hard-code were the only ones a driver could read. That is
# exactly the dependency AGENTS.md §6 forbids ("configurable, never hard-coded in UI strings"): an
# operator who corrects a number would leave the previous one in front of a stranded driver.
#
# The block is therefore a PLACEHOLDER in the built file and this script fills it in at container
# start, from the same EMERGENCY_NUMBERS line the API reads (compose passes `env_file: .env`, so
# one line configures both surfaces). It fails CLOSED: when the variable is absent, the block says
# the numbers are the operator's to configure rather than inventing digits.
#
# The entry format is `labelAr|labelFr|phone`, semicolon-separated, exactly as apps/api parses it.

set -eu

INDEX=/usr/share/nginx/html/index.html
PLACEHOLDER='<!--RH_EMERGENCY_NUMBERS_AR-->'
FALLBACK='الأرقام الطارئة مضبوطة في إعدادات المشغّل، اتصل بالأرقام المحلية المعتمدة'

render() {
  if [ -z "${EMERGENCY_NUMBERS:-}" ]; then
    printf '%s' "$FALLBACK"
    return
  fi

  # One "<Arabic label> على الرقم <digits>" clause per configured entry, so the block names the same
  # services the app renders, in the same order, from the same line.
  sentence=""
  rest="$EMERGENCY_NUMBERS"
  while [ -n "$rest" ]; do
    entry="${rest%%;*}"
    if [ "$entry" = "$rest" ]; then rest=""; else rest="${rest#*;}"; fi
    case "$entry" in
      *"|"*"|"*) ;;
      *) continue ;;
    esac
    label_ar="${entry%%|*}"
    phone="${entry##*|}"
    if [ -z "$phone" ]; then continue; fi
    sentence="${sentence}${label_ar} على الرقم ${phone}، "
  done

  if [ -z "$sentence" ]; then
    printf '%s' "$FALLBACK"
    return
  fi
  # Drop the trailing ARABIC comma + space separator (not the ASCII "," — the first version stripped
  # the wrong character and left a "،" at the end of every rendered sentence).
  printf '%s' "${sentence%، }"
}

RENDERED="$(render)"

# In-place substitution of the single placeholder. Python-free and shell-only: nginx:alpine has no
# node, and the substitution is a literal replace with no regex metacharacters in the replacement.
if [ -f "$INDEX" ] && grep -q "$PLACEHOLDER" "$INDEX"; then
  # A `|` delimiter because the rendered sentence contains `/` (the API's paths) and Arabic text.
  ESCAPED=$(printf '%s' "$RENDERED" | sed -e 's/[\/&]/\\&/g')
  sed -i "s|$PLACEHOLDER|$ESCAPED|g" "$INDEX"
  echo "emergency-noscript: rendered from EMERGENCY_NUMBERS"
else
  echo "emergency-noscript: index.html or its placeholder is missing; serving the built file as-is" >&2
fi

exec "$@"