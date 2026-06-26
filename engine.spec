# PyInstaller spec for Voucher Checker Python engine.
# Run with:
#   pyinstaller engine.spec --clean --noconfirm
# Output:
#   dist/voucher-engine/  (one-folder, recommended for engine + data files)
#
# Notes:
#   - Uses the venv interpreter, not system Python
#   - Includes rule YAML files so the engine can self-boot from the bundled resource

import os
import sys
from pathlib import Path

block_cipher = None

PROJECT_ROOT = Path(SPECPATH).resolve()
ENGINE_DIR = PROJECT_ROOT / 'engine'
VOUCHER_CHECKER_DIR = ENGINE_DIR / 'voucher_checker'
RULES_DIR = VOUCHER_CHECKER_DIR / 'config' / 'rules'
DATA_DIR = VOUCHER_CHECKER_DIR / 'config' / 'data'

# Collect rule YAML and industry data files as bundled resources
datas = [
    (str(RULES_DIR / 'l1_rules.yaml'), 'voucher_checker/config/rules'),
    (str(RULES_DIR / 'l2_tax_rules.yaml'), 'voucher_checker/config/rules'),
    (str(RULES_DIR / 'l2_industry_rules.yaml'), 'voucher_checker/config/rules'),
    (str(RULES_DIR / 'l3_rules.yaml'), 'voucher_checker/config/rules'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'combinations.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'account_aliases.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'industries.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'taxpayer_types.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'accounting_standards.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'thresholds.yaml'), 'voucher_checker/config'),
    (str(VOUCHER_CHECKER_DIR / 'config' / 'strict_vouchers.yaml'), 'voucher_checker/config'),
]

# Hidden imports PyInstaller may miss because they're dynamically loaded
hiddenimports = [
    'yaml',
    'openpyxl',
    'chardet',
    'pandas',
    'voucher_checker',
    'voucher_checker.checker',
    'voucher_checker.batch',
    'voucher_checker.rule_registry',
    'voucher_checker.exemption',
    'voucher_checker.importer',
    'voucher_checker.json_utils',
    'voucher_checker.scorer',
    'voucher_checker.report',
    'voucher_checker.rules_l1',
    'voucher_checker.rules_l2',
    'voucher_checker.rules_l3',
    'voucher_checker.ai_explainer',
    'voucher_checker.document_ocr',
    'voucher_checker.industry_matrix',
    'voucher_checker.config',
    'voucher_checker.config.loader',
    'voucher_checker.config.account_aliases',
    'voucher_checker.config.industries',
    'voucher_checker.config.taxpayer_types',
    'voucher_checker.config.accounting_standards',
    'voucher_checker.config.thresholds',
    'voucher_checker.config.combinations',
    'voucher_checker.config.strict_vouchers',
    'fitz',
    'paddle',
    'paddleocr',
]

a = Analysis(
    [str(ENGINE_DIR / 'server.py')],
    pathex=[str(ENGINE_DIR), str(VOUCHER_CHECKER_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['tkinter', 'matplotlib', 'numpy.tests', 'pytest'],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='voucher-engine',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='voucher-engine',
)
