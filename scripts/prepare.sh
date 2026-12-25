#!/usr/bin/env bash
# [INPUT]: check-build-cache.py 统一图标与宿主依赖。Python 3 与仓库内嵌的 ext/subcast-core 与词典资源。
# [OUTPUT]: 核对内嵌资源。缺少书目时生成示例。按当前打包脚本重建并核对示例。
# [POS]: 首次构建前运行。保留已有完整书目。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -f ext/subcast-core/Cargo.toml || ! -f ext/sip-native/assets/dict/en.sqlite.gz ||
      ! -f ext/subcast-core/assets/logo.png ]]; then
  echo "缺少仓库内嵌的 ext/subcast-core 或词典资源，请检查源码完整性。" >&2
  exit 1
fi
python3 -B scripts/check-build-cache.py seed
if [[ ! -e ext/sip-native/assets/hackerbooks.bin ]]; then
  python3 scripts/pack-hackerbooks.py --sample
fi
if [[ -f ext/sip-native/assets/assets-manifest.json ]]; then
  python3 scripts/assets-manifest.py --verify --allow-sample
else
  python3 scripts/assets-manifest.py --generate
fi
