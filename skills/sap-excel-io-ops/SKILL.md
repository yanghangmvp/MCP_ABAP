---
name: sap-excel-io-ops
description: Excel 与 SAP 数据之间的两个方向。进（上传）：ALSM_EXCEL_TO_INTERNAL_TABLE 类程序报 CONVT_NO_NUMBER / short dump 时，用 LS_EXC_DATA 的 ROW/COL/VALUE 加 sy-tabix 复现 ALSM 读取顺序，定位到具体单元格并报出 Excel 行列号（含「单元格里 TAB 被当列分隔符、列号整体右移」这个必踩的坑）。出（导出）：判定自建报表导出列与源码字段的映射，用「比值对撞 + 总量二次确认」四步配方，不按列标签猜。另含口径桥写法与 openpyxl 读公式双等号等环境事实。
agent_created: true
---

# Excel 与 SAP 数据：两个方向的定位与对账

同一组工具手法，两个相反的作业方向：

| 方向 | 场景 | 输入 → 输出 | 去哪节 |
|---|---|---|---|
| **进**（Excel → SAP） | 批导程序 dump 了，要说清「哪一行哪一列出错」 | ST22 dump → Excel 行列坐标 | §1 |
| **出**（SAP → Excel） | 自建报表导出了，要说清「这列到底是源码哪个字段」 | 导出文件 + 源码 → 映射结论 | §2 |

共用的三条底线：**不靠标签猜、必须逐位对上、先复现再谈差异**。口径桥与本地环境事实在 §3。

---

# 1. 进：从 short dump 定位上传 Excel 的出错单元格

## 1.1 适用场景

上传类报表（`ZFICOB_*` 这类批导程序）在 `MOVE ls_exc_data-value TO <ls_value>` 处 dump，
报 `CX_SY_CONVERSION_NO_NUMBER`（典型：`"CNY" cannot be interpreted as a number`）。

用到的标准结构：

```abap
DATA: BEGIN OF iexcel OCCURS 0.
        INCLUDE STRUCTURE alsmex_tabline.   " ROW / COL / VALUE
DATA: END OF iexcel.
CALL FUNCTION 'ALSM_EXCEL_TO_INTERNAL_TABLE'
  EXPORTING filename = p_file i_begin_col = 1 i_begin_row = 2
            i_end_col = 100 i_end_row = 65535
  TABLES    intern = lt_exc_data.

SORT lt_exc_data BY row col.
LOOP AT lt_exc_data INTO DATA(ls_exc_data).
  ASSIGN COMPONENT ls_exc_data-col OF STRUCTURE gw_export TO <ls_value>.
  MOVE ls_exc_data-value TO <ls_value>.        " <<< dump 在这里
  AT END OF row. APPEND gw_export TO gt_export. CLEAR gw_export. ENDAT.
ENDLOOP.
```

要点：`ls_exc_data-col` 既是 **Excel 列号**，也是 **gw_export 的组件序号**，
所以 gw_export 的字段顺序 = Excel 列顺序（1:1），可由 `GT_EXPORT` 里的值反推列含义。

## 1.2 步骤

### ① 解压 dump

zip 里通常有 `dump_full_ZH.txt`（中文可读版）和 `details/dump_raw.txt`（原始变量区）。

### ② 从 dump 抓三个数

在 `dump_full_ZH.txt` 的「已选择的变量」区找：

```
LS_EXC_DATA
    {0933;0018;CNY}          <- ROW ; COL ; VALUE
<LS_VALUE>
    0.00000                  <- 目标字段当前值（数字型 => 类型不符才报错）
```

同时记下 `SY-TABIX`（本条的排序后位置，如 43567）与工作表 `LT_EXC_DATA` 的 `fill`（总条数）。

> ⚠️ 别只看 raw dump 的 `N0 LS_EXC_DATA-COL / V0 0018`——ROW 往往不在那里，
> ZH 版的 `{ROW;COL;VALUE}` 一行最省事。raw 里 `LS_EXC_DATA-VALUE` 的 hex
> 行末段（如 `43004E00590020...` = UTF-16 "CNY "）可做交叉验证。

### ③ 换算 Excel 行号

`ALSM_EXCEL_TO_INTERNAL_TABLE` 的 ROW **不是** Excel 物理行号：因为 `i_begin_row = 2`
（第 1 行是表头），第一条数据记录记为 `ROW = 1`。

**规律：`Excel 行 = ROW + 1`**（前提是文件第 1 行是表头，数据从第 2 行开始）。

本例 `ROW=0933` → **Excel 第 934 行**。

### ④ 拿到 Excel 文件，定位到具体单元格

用本地 office editor SDK 读文件（`workbuddy-local-office-edit` 技能）：

```bash
cd "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/resources/plugins/workbuddy-builtin/skills/workbuddy-local-office-edit"
python3 edsdk.py call open_file file_path="/abs/x.xlsx"
python3 edsdk.py call sheet_get_sheet_info file_id="/abs/x.xlsx"   # 拿 sheet_id 与行数
python3 edsdk.py call sheet_get_cell_data file_id="..." sheet_id=000004 \
  start_row=0 start_col=0 end_row=0 end_col=51 return_csv=true      # 表头
```

注意 sheet 工具行/列都是 **0-based**，而 dump 的 COL 是 **1-based**：

**`0-based 列 = COL - 1`**，即 COL=18 → `start_col=17`。

### ⑤ 精确定位（最硬的一招）：复现 ALSM 的读取顺序

不要靠肉眼数行。直接模拟 `ALSM_EXCEL_TO_INTERNAL_TABLE` + `SORT BY row col`：

```python
# 读取整表 -> 收集所有非空单元格 (excel_row_1based, excel_col_1based, value)
# 按 (row, col) 升序排序 -> 取第 SY-TABIX 条
```

- 若第 `SY-TABIX` 条落在 `(Excel 行, Excel 列)`，即 100% 确认定位；
- 同时把该行全部非空单元格打印出来，作为交给业务/用户的认行依据。

### ⑥ 交叉验证（强烈建议）

- **表头核对**：读表头行，确认该列的业务含义（例：第 18 列 = 汇率，数字列 → 填 `CNY` 必报错）。
- **总条数核对**：本表非空单元格总数应 ≈ dump 里 `LT_EXC_DATA` 的 `fill`。差几十个以内属正常（CSV 解析口径差异）。
- **GW_EXPORT 核行**：dump 里 `GW_EXPORT` 的当前值就是**出错行已填好的部分**（`AT END OF row` 还没执行，所以没被 CLEAR）。把它的字段与 Excel 表头 1:1 对上，就能报出「公司代码/单据编号/日期」等业务标识，用户可直接搜。

> dump 显示字段值时会截断长字段（如 `SAC SAC A 73918` 截自 `SAC SAC A 73918706 274317178`），
> 所以别用 gw_export 的值去做精确字符串匹配，只用它认行。

## 1.3 坑

0. **★ 单元格里的 TAB 会让列号整体右移 —— 报错列 ≠ Excel 列**
   `ALSM_EXCEL_TO_INTERNAL_TABLE` **把单元格文本里的 TAB（0x09）当列分隔符**：
   一格被拆成两条 `intern` 记录，第二条的 COL = 原 COL + 1，
   并且**从拆分点起，该行后续真实单元格的 COL 全部 +1**。

   实例：Excel 第 934 行「日记帐行说明」(COL 14) 值里含 TAB，`lt_exc_data` 里得到
   `(ROW=934, COL=14)` + `(ROW=934, COL=15)`；于是原本第 17 列的「原币币种 CNY」
   被记成 **COL=18**，第 18 列「汇率」被记成 COL=19。
   程序 `ASSIGN COMPONENT ls_exc_data-col OF STRUCTURE gw_export` 取到 gw_export 第 18 个
   字段（汇率，数字型），`MOVE 'CNY'` → `CX_SY_CONVERSION_NO_NUMBER`。

   ⇒ 看到 dump 的 `LS_EXC_DATA-COL` 时，**必须回 Excel 核对那一行有没有 TAB**；
   有 TAB 就要把 COL 减去「该行拆分次数」才是真实列号。
   ⇒ 复现 ALSM 读取顺序时也要模拟这个拆列行为，否则定位差一位。

   排查套路：用 `sheet_get_cell_data`（structured 模式）扫该 sheet 全表，统计
   `chr(9)` / `chr(10)` / `chr(13)` 出现的 (行,列)。这类「脏字符」通常只集中在少数几行，一眼就能锁定。

1. **中文字段的值在 dump 里是转义/截断的**——`V0` 行可读但会截短；要精确值看 hex 行（UTF-16）。
2. **字段类型差异**：`MOVE '2026-09' TO NUMC(7)` 这类字符→数字文本的赋值会**静默变形**（去掉非数字后右对齐补零 → `0202609`），所以 gw_export 里出现 `0202609` 时不要以为文件里真是这个值——它只是 MOVE 的结果。
3. **NULL vs 空串**：`ALSM` 会跳过空单元格，所以 `gw_export` 里某个字段为空可能是「根本没读到」，而非「读到空值」。
4. **文件可能已被改过**：报错时间 vs 文件 mtime。本例 dump 15:59、xlsx mtime 16:41，出错格现值已是 `1` 而非 `CNY`——定位结论仍成立，但要向用户点明「这份文件在报错后被改过」。
5. **多 sheet 文件**：`ALSM` 只读**一个**工作表（第一个/活动 sheet）。先用第一条数据的公司代码、行数、非空单元格总数判断读的是哪张 sheet，不要默认读的是第一张。

## 1.4 修复建议（给业务/开发的收尾）

1. 把该单元格改回正确数字（本例：汇率填 `1`）。
2. 程序侧别裸 `MOVE`：用 `CATCH CX_SY_CONVERSION_NO_NUMBER` 或先做字符校验，把「第 N 行第 M 列值 X 不是数字」作为消息抛给用户，而不是直接 short dump。

---

# 2. 出：判定导出表的列映射（用数据对撞，不按标签猜）

## 2.1 何时用

- 拿到一份自建 ABAP 报表导出的 Excel（通常是中文表头），要把它按 `工厂+物料`（或别的键）贴到对账表上。
- 导出表里有**语义近似**的列，肉眼分不清哪列对应源码里哪个字段。典型：`接收差额` vs `总入库金额`、`接收数量` vs `总入库数量`、`期初数量` vs `期末数量`。
- 结论会直接决定「两边是否有差额」，错了会得出几百万的虚假差异。

## 2.2 核心原则

**不要按列标签的语义相似度去猜。** 自建报表的导出列标签往往和源码注释 / 字段名不一致，甚至顺序都可能是程序里 `SORT` 出来的。唯一可靠的做法是**找一个只在唯一一组列上成立的恒等式，用真实数据逐位对撞**。

反向也成立：如果按标签猜出来的映射导致「大量行出现差异」，先怀疑映射错了，而不是先怀疑业务差异。

## 2.3 四步配方

### 第 1 步：从源码取权威定义（不靠猜）

在程序文本里定位 `SELECT` 列表 + `TYPES` 定义 + 算法注释，三者互证：

```abap
TYPES: BEGIN OF ty_ztco017,
         ...
         zje_ce  TYPE ztco017-zje_ce,   "接收差额
         zsl_ce  TYPE ztco017-zsl_ce,   "接收数量
       END OF ty_ztco017.

FORM frm_get_ztco017 TABLES it_mbew ... ot_ztco017 ...
  SELECT  ...
          SUM( ztco017~zje_ce ) AS zje_ce,   "接收差额
          SUM( ztco017~zsl_ce ) AS zsl_ce,   "接收数量
    FROM @lt_mbew AS mbew
         INNER JOIN ztco017 ON mbew~matnr = ztco017~matnr
                           AND ...
                           AND ztco017~bklas = @gc_bklas-val_5010   "评估类锁定
    GROUP BY ...
```

要点：
- 注释里的中文名（"接收差额"）**不一定**等于导出列标签。本例导出标签写的是"接收差额"确实对上了，但不能假设。
- 记下筛选条件（`bklas = 5010`、`jahrper = @iv_period`、`bwkey`）。对账时导出必须用**同样的筛选**，否则行数不一致。
- 找到消费该字段的公式（本例 `amt_zu = qty_zu * zje_ce / zsl_ce`），它就是构造比值恒等式的素材。

### 第 2 步：构造一个「只在唯一一组列上成立」的比值恒等式

从源码公式反推一个**可观测的比值**，然后用导出数据交叉验证。

本例：源码 `入库金额 = 入库数量 × ZJE_CE / ZSL_CE`，
→ 若映射正确，则 **`导出ZJE_CE列 ÷ 导出ZSL_CE列` 必须等于 `报表入库金额 ÷ 报表入库数量`**（对同一 `工厂+物料` 行）。

这一步的关键是**选一个能把候选列区分开的比值**。本例候选是两对：`(F,G)` 与 `(H,J)`。
- `F/G` = 接收差额/接收数量 = 单位价值
- `H/J` = 总入库金额/总入库数量 = 也接近单位价值 → **两个比值都能过**？

不行。要看量级：`接收差额` 是 ML 的**差异**，`总入库金额` 是**全额**，二者数量级差很多（本例 `ΣF = 269,762,133.56`，`ΣH` 明显更大）。所以比值恒等式要选**能放大差异**的那种，或直接比总量的量级。

### 第 3 步：多样本逐位对撞（相对误差 < 1e-6）

不要只验一行 —— 一行可能碰巧。取 5~10 个量级不同的样本，逐一算两侧比值：

```python
for matnr in samples:
    a = report_amt[matnr] / report_qty[matnr]      # 报表侧单位价
    b1 = exp[matnr]["F"] / exp[matnr]["G"]          # 候选 1
    b2 = exp[matnr]["H"] / exp[matnr]["J"]          # 候选 2
    assert abs(a - b1) / max(abs(a),1e-12) < 1e-6   # 只有候选 1 全过
```

判据：**全部样本只与唯一一组列逐位相等（相对误差 ≈ 0）**，其余候选至少有一个样本明显不等。

### 第 4 步：总量做二次确认

比值相等还可能是巧合（例如两个字段恰好成比例）。再用**合计**做独立确认：

```
导出 F 列合计 = 269,762,133.563363
报表 入库金额合计 = 269,762,133.563363   ← 逐位相同
导出 G 列合计 = 561,105
报表 入库数量合计 = 561,105
```

总量逐位相同，映射才算钉死。

### （可选）第 5 步：负例验证

确认「错误的那组列」确实会失败 —— 跑一次错误映射，看它是否复现出夸张的虚假差额（本例错误映射产出 `−1,313,108.85`、113 个物料"有差异"）。如果错误映射也能过，说明你的恒等式没有区分力，回第 2 步换一个。

## 2.4 真实踩坑案例：ZJE_CE 被错映射成「总入库金额」

**背景**：ZFIR007B 项目75（总账口径）= 269,960,412.57；ZCOR007N PROD 入库金额（ML 口径）= 269,762,133.56。

**错误过程**：把 `ZJE_CE/ZSL_CE` 映射到导出表的 `H 总入库金额 / J 总入库数量`（按标签语义猜），得出：
- 虚假差额 `−1,313,108.85`
- 113 个物料"有差异"

**纠正过程**：回查源码注释确认 `zje_ce`=接收差额、`zsl_ce`=接收数量；再用 5 个物料的单位价对撞：
- `报表 I÷H` 与 `F÷G` → 5/5 相对误差 = 0
- `报表 I÷H` 与 `H÷J` → 明显不等
- 二次确认：`ΣF = 269,762,133.563363` 与报表 `I652` 逐位相同

**纠正后结论**：650/650 行差额全为 0，**报表侧没有算错**。原猜测的「分摊失真/丢金额」全部作废。

**教训**：**「大面积出现差额」是映射错了的第一信号，不是业务差异的第一信号。**

## 2.5 四个实战分册

四步法之外，`references/` 里是一条连续取证链：

| 阶段 | 文件 | 什么时候读 |
|---|---|---|
| 复现：从 `FAGLFLEXT` 原始导出还原自建总账报表 | [`references/faglflext-reproduce.md`](references/faglflext-reproduce.md)（实战二） | 手上只有整表导出，要复现报表口径 |
| 定位：复现不了时用会计恒等式把差异压到某一侧 | [`references/reconcile-identity.md`](references/reconcile-identity.md)（实战三） | 差额找不到出处、穷举全落空 |
| 坐实：用 `ACDOCA` 行项目核对总计表、抓口径断裂 | [`references/acdoca-vs-faglflext.md`](references/acdoca-vs-faglflext.md)（实战四） | 需要行项目把「已解释/未解释」分开 |
| 取数：怎么让用户把 `ACDOCA` 明细导出来 | [`references/acdoca-export-guide.md`](references/acdoca-export-guide.md)（实战五） | 要给别人写操作指引 |

> 通用心法只有一句：**先复现到逐位，再谈差异；差异必须拆成「已解释 / 未解释」两段，不能整包说成漏账。**

---

# 3. 两边共用

## 3.1 口径桥（reconciliation bridge）的写法

判定列映射之外，两边口径不同时必须显式声明「对标哪个项目号」，否则残余差额没有意义。

本例：
```
W  = 进销存 PROD 入库金额合计         = 269,762,133.563363
75 = ZFIR007B 项目75（总账口径）      = 269,960,412.570000
W − 75 = −198,279.006637

# 换口径：75 = 66 − 67 − 70  →  66 − 67 = 75 + 70
66−67 = 270,080,518.09
W + 工厂间入库 K(270,641.202727) − 120,105.52(项目70) − (66−67) = −47,743.323910
```

要点：
- **两个口径的残余值不是同一个数**：对标 75 是 −198,279.01，对标 66−67 是 −47,743.32。写结论必须带上「对标 XXX」。
- 单列但不计入主列的口径项（本例"工厂间入库"）要在桥里显式加减。
- 残余占比写出来（本例 0.018%）帮助判断是不是「可忽略」。

## 3.2 openpyxl 读公式显示双等号 `==` 不是写坏了

`ws.cell(r,c).value` 读回 `'==Y2-I2'` 看着像坏了。实际 openpyxl 规范是 `<f>` 标签**内含**前导 `=`：

```xml
<c r="Z2" s="9"><f>=Y2-I2</f><v>0</v></c>   <!-- 正确 -->
```

读回时 openpyxl 会再补一个 `=`，属**显示现象**。校验方法：解压 xlsx 看 `xl/worksheets/sheet1.xml` 原始片段，而不是只看 openpyxl 的读回值。

## 3.3 环境备注（本机）

- Python：`python3`（已装 openpyxl）
- 读大导出表用 `openpyxl.load_workbook(path, read_only=True, data_only=True)` 提速。
- **不要**去连 SAP 查数验证：本项目（某客户）不在本机 MCP 配置里，`adt-dev` 指向的是另一套系统（`sapdev.example.com` client 100）。一切以本地源码文本 + 导出文件为准。
