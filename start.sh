#!/usr/bin/env bash
# تشغيل ROBIN. لو حصلت مشكلة، شوف README.
set -e
cd "$(dirname "$0")"
exec node server.mjs
