"""配置入口

提供对外的统一调用接口，详见 loader.py 中的函数。
模块内部按照功能拆分到子模块：
  - thresholds.py          阈值
  - account_aliases.py     科目别名
  - industries.py          行业
  - taxpayer_types.py      纳税人类型
  - accounting_standards.py 会计准则/制度
  - strict_vouchers.py     行业刚性凭证
  - combinations.py        5×2 组合矩阵
  - rules/                 L1/L2/L3 规则
"""
