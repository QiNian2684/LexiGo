release_tag_commit() {
  local tag="$1" refs
  refs="$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}")" || return
  awk '/\^\{\}$/ {peeled=$1; next} {ref=$1} END {print (peeled ? peeled : ref)}' <<< "$refs"
}

download_public_asset() {
  local url="$1" destination="$2"
  shift 2
  curl --disable --fail --silent --show-error --location --retry 2 --retry-all-errors \
    --connect-timeout 15 --max-time 120 --proto '=https' --proto-redir '=https' \
    --output "$destination" --write-out '%{http_code}' "$@" -- "$url"
}

verify_public_asset() {
  local url="$1" destination="$2" checksum="$3" original="$4" status
  if [[ ! -f "$original" || "$destination" -ef "$original" ]]; then
    printf 'The public download must be saved separately from its build artifact.\n' >&2
    return 1
  fi
  status="$(download_public_asset "$url" "$destination")" || return
  if [[ "$status" != 200 ]]; then
    printf 'Expected a full HTTP 200 download, got %s for %s\n' "$status" "$url" >&2
    return 1
  fi
  printf '%s  %s\n' "$checksum" "$destination" | sha256sum --strict --check || return
  cmp -- "$original" "$destination"
}

verify_public_apk_ranges() {
  local url="$1" original="$2" work="$3"
  local part="$work/apk-range.bin" headers="$work/apk-range.headers"
  local size segment_size first last count status range
  size="$(stat --format=%s -- "$original")" || return
  (( size > 0 )) || return 1
  segment_size=$(( (size + 1) / 2 ))
  for ((first = 0; first < size; first += segment_size)); do
    last=$(( first + segment_size - 1 ))
    if (( last >= size )); then
      last=$(( size - 1 ))
    fi
    count=$(( last - first + 1 ))
    status="$(download_public_asset "$url" "$part" \
      --range "$first-$last" --dump-header "$headers")" || return
    if [[ "$status" == 200 ]]; then
      cmp -- "$original" "$part" || return
      printf 'Server returned a complete, byte-identical APK to the Range request.\n'
      return
    fi
    # Ignore proxy, redirect and retry headers preceding the final response.
    range="$(awk '
      /^HTTP\// { value = "" }
      tolower($1) == "content-range:" { sub(/\r$/, ""); value = $2 " " $3 }
      END { print value }
    ' "$headers")" || return
    if [[ "$status" != 206 || "$range" != "bytes $first-$last/$size" ]]; then
      printf 'Unexpected HTTP status or Content-Range for APK bytes %s-%s.\n' "$first" "$last" >&2
      return 1
    fi
    if [[ "$(stat --format=%s -- "$part")" != "$count" ]] ||
      ! cmp --silent --bytes="$count" --ignore-initial="0:$first" -- "$part" "$original"; then
      printf 'Public APK bytes %s-%s differ from the verified build.\n' "$first" "$last" >&2
      return 1
    fi
    printf 'Public APK range %s-%s/%s matches the verified build.\n' "$first" "$last" "$size"
  done
}

write_apk_notes() {
  local notes_file="$1" apk="$2" url="$3" notice="${4:-}" notes checksum
  notes="$(awk '
    /^<!-- lexigo-apk-checksum:start -->$/ {skip=1; next}
    /^<!-- lexigo-apk-checksum:end -->$/ {skip=0; next}
    !skip
  ' "$notes_file")"
  checksum="$(sha256sum -- "$apk")"
  if [[ -n "$notes" ]]; then
    printf '%s\n\n' "$notes"
  fi
  printf '%s\n\n' '<!-- lexigo-apk-checksum:start -->' '### Android 下载校验'
  if [[ -n "$notice" ]]; then
    printf '%s\n\n' "$notice"
  fi
  printf -- '- 安装包 [`%s`](%s)\n- 大小 `%s` 字节\n- SHA-256 `%s`\n\n' \
    "$(basename "$apk")" "$url" "$(stat --format=%s -- "$apk")" "${checksum%% *}"
  printf '%s\n' '<!-- lexigo-apk-checksum:end -->'
}
