#!/usr/bin/env bash
# Use the OIDC dist-tag capable CLI without configuring a registry credential.
set -euo pipefail
dir=$(mktemp -d "${RUNNER_TEMP:?}/release-npm.XXXXXXXX")
curl --proto '=https' --fail --silent --show-error --location \
  https://registry.npmjs.org/npm/-/npm-11.21.0.tgz --output "$dir/npm.tgz"
actual=$(openssl dgst -sha512 -binary "$dir/npm.tgz" | openssl base64 -A)
test "$actual" = 'Zov8KhamNneiLdELtj5YALtNmJW4L4fCLTzjfpzXG2w6MSHcf0UxgdlK5uloCuksWT+7mGUU7wi79cO6RqivPg=='
tar -xzf "$dir/npm.tgz" -C "$dir"
mkdir "$dir/bin"
ln -s "$dir/package/bin/npm-cli.js" "$dir/bin/npm"
test "$("$dir/bin/npm" --version)" = 11.21.0
echo "$dir/bin" >> "${GITHUB_PATH:?}"
