import BJson
import CnLaw.Kernel.Organization

namespace RuleSandbox.Bridge

open RuleSandbox.BJson

abbrev ModelRunner := Array Val → Except String Val

def parseTri (j : Val) : Except String CnLaw.Organization.FactStatus :=
  match j with
  | .str s =>
    if s == "established" then .ok .established
    else if s == "negated" then .ok .negated
    else if s == "undetermined" then .ok .undetermined
    else .error ("非法 FactStatus 字符串: " ++ s)
  | .bool b => .ok (if b then .established else .negated)
  | _ => .error "FactStatus 参数必须是三值字符串"

def serTri (t : CnLaw.Organization.FactStatus) : Val :=
  match t with
  | .established => Val.str "established"
  | .negated => Val.str "negated"
  | .undetermined => Val.str "undetermined"

def parseNat (j : Val) : Except String Nat :=
  match j with
  | .num n => if n >= 0 then .ok n.toNat else .error ("Nat 不能为负数: " ++ toString n)
  | _ => .error "Nat 参数必须是整数 JSON 数字"

def serNat (n : Nat) : Val := Val.num (Int.ofNat n)

def parseInt (j : Val) : Except String Int :=
  match j with
  | .num n => .ok n
  | _ => .error "Int 参数必须是整数 JSON 数字"

def serInt (n : Int) : Val := Val.num n

def parseBool (j : Val) : Except String Bool :=
  match j with
  | .bool b => .ok b
  | _ => .error "Bool 参数必须是 true/false"

def serBool (b : Bool) : Val := Val.bool b

def parseString (j : Val) : Except String String :=
  match j with
  | .str s => .ok s
  | _ => .error "String 参数必须是字符串"

def serString (s : String) : Val := Val.str s

def parseOpt (inner : Val → Except String α) (j : Val) : Except String (Option α) :=
  match j with
  | .null => .ok none
  | _ => do let v ← inner j; pure (some v)

def serOpt (ser : α → Val) (o : Option α) : Val :=
  match o with
  | none => Val.null
  | some a => ser a

def parseOptNat (j : Val) : Except String (Option Nat) :=
  parseOpt parseNat j

def serOptNat (o : Option Nat) : Val :=
  serOpt serNat o

def withDslPath (segment : String) (parsed : Except String α) : Except String α :=
  parsed.mapError fun msg =>
    if msg.startsWith "公式 $" then "公式 $" ++ segment ++ (msg.drop 4).toString else msg

def parseList (inner : Val → Except String α) (j : Val) : Except String (List α) :=
  match j with
  | .arr xs => xs.toList.zipIdx.mapM fun (v, i) => withDslPath ("[" ++ toString i ++ "]") (inner v)
  | _ => .error "List 参数必须是 JSON 数组"

def serList (ser : α → Val) (xs : List α) : Val :=
  Val.arr (xs.toArray.map ser)

def parseProd (fa : Val → Except String α) (fb : Val → Except String β) (j : Val) : Except String (α × β) :=
  match j with
  | .arr xs =>
    if xs.size == 2 then do
      let a ← withDslPath "[0]" (fa xs[0]!)
      let b ← withDslPath "[1]" (fb xs[1]!)
      pure (a, b)
    else .error ("元组参数必须是长度 2 的数组，当前长度 " ++ toString xs.size)
  | _ => .error "元组参数必须是 JSON 数组"

def serProd (sa : α → Val) (sb : β → Val) (p : α × β) : Val :=
  Val.arr #[sa p.1, sb p.2]

def parseFin (n : Nat) (j : Val) : Except String (Fin n) := do
  let v ← parseNat j
  if h : v < n then pure ⟨v, h⟩ else .error ("Fin " ++ toString n ++ " 参数须为非负整数且 < " ++ toString n ++ "，实收 " ++ toString v)

def serFin {n : Nat} (f : Fin n) : Val := serNat f.val

def parseSum (fa : Val → Except String α) (fb : Val → Except String β) (j : Val) : Except String (Sum α β) := do
  let tag ← parseString (← RuleSandbox.BJson.getField j "tag")
  let valJ ← RuleSandbox.BJson.getField j "value"
  if tag == "inl" then
    let a ← withDslPath ".value" (fa valJ)
    pure (Sum.inl a)
  else if tag == "inr" then
    let b ← withDslPath ".value" (fb valJ)
    pure (Sum.inr b)
  else
    .error ("Sum 参数 tag 须为 inl 或 inr，实收: " ++ tag)

def serSum (sa : α → Val) (sb : β → Val) (s : Sum α β) : Val :=
  match s with
  | Sum.inl a => Val.obj [("tag", Val.str "inl"), ("value", sa a)]
  | Sum.inr b => Val.obj [("tag", Val.str "inr"), ("value", sb b)]

def serSubtype {α : Type} {p : α → Prop} (sa : α → Val) (s : Subtype p) : Val := sa s.val

def objField (j : Val) (key : String) : Except String Val :=
  RuleSandbox.BJson.getField j key

def optField (j : Val) (key : String) : Option Val :=
  match j with
  | .obj fs => (fs.find? (fun p => p.1 == key)).map (fun p => p.2)
  | _ => none

def responseJson (r : Except String Val) : String :=
  match r with
  | .ok v => RuleSandbox.BJson.toStr (Val.obj [("ok", Val.bool true), ("result", v)])
  | .error e =>
    -- Both diagnostics come from generated BridgeMeta guards. Report them
    -- separately from a trap or missing resource when varying an input.
    let kind :=
      if e.startsWith "公式 $" then [("inputError", Val.str "formula")]
      else if e == "字段/参数自动证明约束不满足" || e == "Subtype 谓词约束不满足" then
        [("inputError", Val.str "constraint")]
      else []
    RuleSandbox.BJson.toStr (Val.obj ([("ok", Val.bool false), ("error", Val.str e)] ++ kind))

-- Kleene K3 three-valued connectives on FactStatus (established / negated / undetermined).

def triNot (a : CnLaw.Organization.FactStatus) : CnLaw.Organization.FactStatus :=
  match a with
  | .established => .negated
  | .negated => .established
  | .undetermined => .undetermined

def triAnd (a b : CnLaw.Organization.FactStatus) : CnLaw.Organization.FactStatus :=
  match a, b with
  | .negated, _ => .negated
  | _, .negated => .negated
  | .established, .established => .established
  | _, _ => .undetermined

def triOr (a b : CnLaw.Organization.FactStatus) : CnLaw.Organization.FactStatus :=
  match a, b with
  | .established, _ => .established
  | _, .established => .established
  | .negated, .negated => .negated
  | _, _ => .undetermined

def triIf (c a b : CnLaw.Organization.FactStatus) : CnLaw.Organization.FactStatus :=
  match c with
  | .established => a
  | .negated => b
  | .undetermined =>
    match a, b with
    | .established, .established => .established
    | .negated, .negated => .negated
    | .undetermined, .undetermined => .undetermined
    | _, _ => .undetermined

def checkPropWith (p : Prop) (inst : Decidable p) (errMsg : String) : Except String (PLift p) :=
  letI : Decidable p := inst
  if h : p then .ok (PLift.up h) else .error errMsg

def triOrd (a : CnLaw.Organization.FactStatus) : Nat :=
  match a with
  | .negated => 0
  | .undetermined => 1
  | .established => 2

private def extractOneField (v : Val) (ex : Val) : Except String Val :=
  match ex with
  | .null => .ok v
  | .obj _ =>
    match optField ex "field" with
    | some (.str f) => objField v f
    | _ =>
      match optField ex "index" with
      | some (.num i) =>
        if i < 0 then .error "extract.index 不能为负"
        else match v with
          | .arr xs =>
            if i.toNat < xs.size then .ok xs[i.toNat]!
            else .error ("extract.index 超出数组长度: " ++ toString i)
          | _ => .error "extract.index 目标不是数组"
      | _ => .ok v
  | _ => .ok v

def resolveClaimTri (v : Val) : Except String CnLaw.Organization.FactStatus :=
  match parseTri v with
  | .ok t => .ok t
  | .error _ =>
    match v with
    | .obj fs =>
      let fieldTri (k : String) : Option CnLaw.Organization.FactStatus :=
        (fs.find? (fun p => p.1 == k)).bind (fun p => (parseTri p.2).toOption)
      let triFields := fs.filter (fun p => (parseTri p.2).toOption.isSome)
      match fieldTri "violated" with
      | some t => .ok t
      | none =>
        match fieldTri "conclusion" with
        | some t => .ok t
        | none =>
          match triFields with
          | [(k, fv)] =>
            match parseTri fv with
            | .ok t => .ok t
            | .error _ => .error ("字段 " ++ k ++ " 非三值")
          | _ => .error "论据模型输出不是单一三值，请在 var 节点用 extract（field 或 index）指定取哪个字段作为论据真值"
    | _ => .error "无法从论据模型输出提取三值真值，请在 var 节点用 extract 指定字段"

private def evalLogicNode (n : Val) (results : Val) (fuel : Nat) : Except String CnLaw.Organization.FactStatus :=
  match fuel with
  | 0 => .error "逻辑公式嵌套过深"
  | fuel + 1 => do
    let opJ ← objField n "op"
    let op ← parseString opJ
    if op == "var" || op == "claim" then
      let idJ := match optField n "id" with | some x => x | none => (optField n "claim").getD Val.null
      let id ← parseString idJ
      let raw ← objField results id
      let ex := (optField n "extract").getD Val.null
      let v ← extractOneField raw ex
      resolveClaimTri v
    else if op == "lit" then
      let v ← objField n "value"
      parseTri v
    else if op == "not" then
      let a ← objField n "arg"
      let ea ← evalLogicNode a results fuel
      pure (triNot ea)
    else if op == "and" then
      let as ← objField n "args"
      let arr ← RuleSandbox.BJson.asArr as
      let mut acc : CnLaw.Organization.FactStatus := .established
      for child in arr do
        let ec ← evalLogicNode child results fuel
        acc := triAnd acc ec
      pure acc
    else if op == "or" then
      let as ← objField n "args"
      let arr ← RuleSandbox.BJson.asArr as
      let mut acc : CnLaw.Organization.FactStatus := .negated
      for child in arr do
        let ec ← evalLogicNode child results fuel
        acc := triOr acc ec
      pure acc
    else if op == "implies" then
      let aJ := match optField n "a" with | some x => x | none => (optField n "left").getD Val.null
      let bJ := match optField n "b" with | some x => x | none => (optField n "right").getD Val.null
      let ea ← evalLogicNode aJ results fuel
      let eb ← evalLogicNode bJ results fuel
      pure (triOr (triNot ea) eb)
    else if op == "cmp" then
      let aJ ← objField n "a"
      let bJ ← objField n "b"
      let ea ← evalLogicNode aJ results fuel
      let eb ← evalLogicNode bJ results fuel
      let cmpOp := match optField n "cmpOp" with | some (.str s) => s | _ => (match optField n "compareOp" with | some (.str s) => s | _ => "==")
      let x := triOrd ea
      let y := triOrd eb
      let ok :=
        if cmpOp == "==" then x == y
        else if cmpOp == "!=" then !(x == y)
        else if cmpOp == "<" then x < y
        else if cmpOp == "<=" then x ≤ y
        else if cmpOp == ">" then x > y
        else if cmpOp == ">=" then x ≥ y
        else false
      if cmpOp != "==" && cmpOp != "!=" && cmpOp != "<" && cmpOp != "<=" && cmpOp != ">" && cmpOp != ">=" then
        .error ("不支持的 cmpOp: " ++ cmpOp)
      else
        pure (if ok then .established else .negated)
    else
      .error ("未知逻辑公式节点 op: " ++ op)

def evalLogic (logicVal resultsVal : Val) : Except String Val := do
  let t ← evalLogicNode logicVal resultsVal 128
  pure (serTri t)

def evalLogicJson (logicStr resultsStr : String) : String :=
  match RuleSandbox.BJson.parse logicStr, RuleSandbox.BJson.parse resultsStr with
  | .ok lj, .ok rj => responseJson (evalLogic lj rj)
  | .error e, _ => responseJson (.error ("logic JSON 解析失败: " ++ e))
  | _, .error e => responseJson (.error ("results JSON 解析失败: " ++ e))


-- Object keys are unique after parsing. Only arrays carry positional meaning.
private def orderedEntries (fields : List (String × Val)) : List (String × Val) :=
  fields.mergeSort (fun left right => decide (left.1 ≤ right.1))

private partial def sameValue (a b : Val) : Bool :=
  match a, b with
  | .null, .null => true
  | .bool x, .bool y => x == y
  | .num x, .num y => x == y
  | .str x, .str y => x == y
  | .arr xs, .arr ys => xs.isEqv ys sameValue
  | .obj xs, .obj ys =>
    xs.length == ys.length &&
      (orderedEntries xs).isEqv (orderedEntries ys)
        (fun x y => x.1 == y.1 && sameValue x.2 y.2)
  | _, _ => false

-- Construct the whole function once, before a model can call it. No failing operation
-- is deferred into the pure closure. σ is the tuple of real Lean arguments.
abbrev DslStatus := CnLaw.Organization.FactStatus

structure DslTruth (σ : Type) where
  run : σ → DslStatus
  canUnknown : Bool

inductive DslTerm (σ α : Type) where
  | literal (v : Val)
  | natural (get : σ → Nat)
  | integer (get : σ → Int)
  | flag (get : σ → Bool)
  | status (get : DslTruth σ)
  | source (get : σ → Val) (fields : List (String × DslTerm σ α)) (direct : Option (σ → α))
  | choose (cond : DslTruth σ) (yes no : DslTerm σ α)
  | positive (get : σ → Nat)

structure DslTarget (α : Type) where
  label : String
  proposition : Bool := false
  parse : Val → Except String α
  natural : Option (Nat → α) := none
  integer : Option (Int → α) := none
  flag : Option (Bool → α) := none
  status : Option (DslStatus → α) := none

private def dslError (path msg : String) : String := "公式 " ++ path ++ "：" ++ msg

private def atPath {β : Type} (path : String) (v : Except String β) : Except String β :=
  v.mapError (dslError path)

private def yesNo (b : Bool) : DslStatus := if b then .established else .negated

variable {σ α : Type}

private partial def DslTerm.raw (t : DslTerm σ α) : σ → Val :=
  match t with
  | .literal v => fun _ => v
  | .natural f | .positive f => fun x => serNat (f x)
  | .integer f => fun x => serInt (f x)
  | .flag f => fun x => .bool (f x)
  | .status c => fun x => serTri (c.run x)
  | .source f _ _ => f
  | .choose c a b =>
    let y := a.raw
    let n := b.raw
    fun x => match c.run x with
      | .established => y x
      | .negated => n x
      | .undetermined => if sameValue (y x) (n x) then y x else serTri .undetermined

private def DslTerm.kind (t : DslTerm σ α) : String :=
  match t with
  | .literal v => (RuleSandbox.BJson.toStr v).take 128 |>.toString
  | .natural _ | .positive _ => "Nat"
  | .integer _ => "Int"
  | .flag _ => "Bool"
  | .status _ => "FactStatus"
  | .source .. => "函数输入"
  | .choose .. => "条件表达式"

private def selectBranch {β : Type} (c : DslTruth σ) (yes no : σ → β) : σ → β :=
  -- Only called for a condition established to have the two definite outcomes.
  fun x => if c.run x == .established then yes x else no x

private partial def DslTerm.truth (t : DslTerm σ α) (path : String) : Except String (DslTruth σ) := do
  match t with
  | .literal v =>
    let f ← atPath path (parseTri v)
    return ⟨fun _ => f, f == .undetermined⟩
  | .flag g => return ⟨fun x => yesNo (g x), false⟩
  | .status c => return c
  | .choose c a b =>
    let y ← a.truth (path ++ ".then")
    let n ← b.truth (path ++ ".else")
    let rawA := a.raw
    let rawB := b.raw
    return ⟨fun x => match c.run x with
      | .established => y.run x
      | .negated => n.run x
      | .undetermined => if sameValue (rawA x) (rawB x) then y.run x else .undetermined,
      c.canUnknown || y.canUnknown || n.canUnknown⟩
  | _ => throw (dslError path ("期望布尔或三值，实际为 " ++ t.kind))

structure DslNumber (σ : Type) where
  run : σ → Int
  nonnegative : Bool
  fixed : Option Int
  positive : Bool

private partial def DslTerm.number (t : DslTerm σ α) (path : String) : Except String (DslNumber σ) := do
  match t with
  | .literal (.num n) => return ⟨fun _ => n, decide (n ≥ 0), some n, decide (n > 0)⟩
  | .integer f => return ⟨f, false, none, false⟩
  | .natural f => return ⟨fun x => Int.ofNat (f x), true, none, false⟩
  | .positive f => return ⟨fun x => Int.ofNat (f x), true, none, true⟩
  | .choose c a b =>
    let y ← a.number (path ++ ".then")
    let n ← b.number (path ++ ".else")
    if c.canUnknown then throw (dslError path "未确定条件的两个分支不能保证返回整数")
    return ⟨selectBranch c y.run n.run, y.nonnegative && n.nonnegative, none, y.positive && n.positive⟩
  | _ => throw (dslError path ("期望整数，实际为 " ++ t.kind))

private partial def DslTerm.project (t : DslTerm σ α) (name path : String) : Except String (DslTerm σ α) := do
  match t with
  | .literal v => return .literal (← atPath path (objField v name))
  | .source _ fields _ =>
    match fields.find? (fun e => e.1 == name) with
    | some (_, f) => return f
    | none => throw (dslError path ("不存在字段 " ++ name ++ "，可用字段 " ++ String.intercalate "、" (fields.map Prod.fst)))
  | .choose c a b =>
    if c.canUnknown then throw (dslError path "无法从可能未确定的对象读取字段")
    return .choose c (← a.project name (path ++ ".then")) (← b.project name (path ++ ".else"))
  | _ => throw (dslError path ("无法从 " ++ t.kind ++ " 读取字段 " ++ name))

-- A constant function is also used in build-time sample theorems. Keep
-- its checked decoder reducible without unfolding a partial DSL interpreter.
private def finishLiteral (v : Val) (target : DslTarget α) (path : String) :
    Except String (σ → α) := do
  match target.parse v with
  | .ok a => return fun _ => a
  | .error msg =>
    let mismatch := "期望 " ++ target.label ++ "，实际为 " ++ (DslTerm.literal v : DslTerm σ α).kind
    throw (dslError (path ++ ".value") (mismatch ++ "。" ++ msg))

private partial def DslTerm.finish (t : DslTerm σ α) (target : DslTarget α) (path : String) :
    Except String (σ → α) := do
  let mismatch := "期望 " ++ target.label ++ "，实际为 " ++ t.kind
  match t with
  | .literal v => return ← finishLiteral v target path
  | .natural f | .positive f =>
    if let some k := target.natural then return fun x => k (f x)
    if let some k := target.integer then return fun x => k (Int.ofNat (f x))
  | .integer f =>
    if let some k := target.integer then return fun x => k (f x)
  | .flag f =>
    if let some k := target.flag then return fun x => k (f x)
    if let some k := target.status then return fun x => k (yesNo (f x))
  | .status c =>
    if target.proposition && !c.canUnknown then
      if let some k := target.flag then return fun x => k (c.run x == .established)
    if let some k := target.status then return fun x => k (c.run x)
  | .source _ _ direct =>
    if let some k := direct then return k
  | .choose c a b =>
    let y ← a.finish target (path ++ ".then")
    let n ← b.finish target (path ++ ".else")
    if !c.canUnknown then return selectBranch c y n
    let some k := target.status
      | throw (dslError (path ++ ".cond") ("条件可能未确定，分支不同时 " ++ target.label ++ " 无法表示该结果"))
    let rawA := a.raw
    let rawB := b.raw
    return fun x => match c.run x with
      | .established => y x
      | .negated => n x
      | .undetermined => if sameValue (rawA x) (rawB x) then y x else k .undetermined
  throw (dslError path mismatch)

-- Preserve known values under strong Kleene connectives, including the
-- absorbing cases false ∧ unknown and true ∨ unknown.
private def DslTerm.fixedTruth (term : DslTerm σ α) : Option DslStatus :=
  match term with
  | .literal v => (parseTri v).toOption
  | _ => none

private def compileComparison (op path : String) (a b : DslTerm σ α) : Except String (DslTerm σ α) := do
  if op == "==" || op == "!=" then
    if let (.literal x, .literal y) := (a, b) then
      return .literal (serTri (yesNo (sameValue x y == (op == "=="))))
    let x := a.raw
    let y := b.raw
    return .status ⟨fun s => yesNo (sameValue (x s) (y s) == (op == "==")), false⟩
  let x ← a.number (path ++ ".args[0]")
  let y ← b.number (path ++ ".args[1]")
  let cmp : Int → Int → Bool ← match op with
    | "<" => pure (fun i j => decide (i < j))
    | "<=" => pure (fun i j => decide (i ≤ j))
    | ">" => pure (fun i j => decide (i > j))
    | ">=" => pure (fun i j => decide (i ≥ j))
    | _ => throw (dslError (path ++ ".cmpOp") ("不支持的比较 " ++ op))
  if let (some i, some j) := (x.fixed, y.fixed) then return .literal (serTri (yesNo (cmp i j)))
  return .status ⟨fun s => yesNo (cmp (x.run s) (y.run s)), false⟩

private def compileArithmetic (op path : String) (terms : List (DslTerm σ α)) : Except String (DslTerm σ α) := do
  let count := terms.length
  let variadic := op == "add" || op == "mul"
  if count < 2 || (!variadic && count != 2) then
    let needs := if variadic then "至少" else "恰好"
    throw (dslError (path ++ ".args") (op ++ " 需要" ++ needs ++ "两个操作数，实际收到 " ++ toString count ++ " 个"))
  let nums ← terms.zipIdx.mapM fun (v, i) => v.number (path ++ ".args[" ++ toString i ++ "]")
  let a :: b :: _ := nums | throw (dslError path "缺少操作数")
  if op == "div" then
    if b.fixed == some 0 then throw (dslError (path ++ ".args[1]") "除数为零，请提供非零除数")
    if b.fixed.isNone && !b.positive then
      throw (dslError (path ++ ".args[1]") "无法保证除数非零，请明确给出非零除数")
  let combine : Int → Int → Int ← match op with
    | "add" => pure (· + ·)
    | "mul" => pure (· * ·)
    | "sub" => pure (· - ·)
    | "div" => pure (· / ·)
    | _ => throw (dslError path ("不支持的算术运算 " ++ op))
  if let some values := nums.mapM (·.fixed) then
    let x :: xs := values | throw (dslError path "缺少操作数")
    return .literal (.num (xs.foldl combine x))
  let run := fun s => nums.tail.foldl (fun total item => combine total (item.run s)) (a.run s)
  if op != "sub" && nums.all (·.nonnegative) then
    let n := fun s => (run s).toNat
    if (op == "add" && nums.any (·.positive)) || (op == "mul" && nums.all (·.positive)) then
      return .positive n
    return .natural n
  return .integer run

private abbrev DslEnv (σ α : Type) := List (String × DslTerm σ α × Nat)

private partial def compileTerm (node : Val) (args : Array (DslTerm σ α)) (env : DslEnv σ α)
    (path : String) (depth : Nat) : StateT Nat (Except String) (DslTerm σ α) := do
  if depth == 0 then throw (dslError path "公式嵌套超出预算")
  let charge := fun (cost : Nat) => do
    let left ← get
    if cost > left then throw (dslError path "公式展开超出预算")
    set (left - cost)
  charge 1
  let field := fun name => atPath path (objField node name)
  let text := fun name => do atPath (path ++ "." ++ name) (parseString (← field name))
  let sub := fun key => do compileTerm (← field key) args env (path ++ "." ++ key) (depth - 1)
  let op ← text "op"
  match op with
  | "lit" => return .literal (← field "value")
  | "arg" =>
    let i ← atPath (path ++ ".index") (parseNat (← field "index"))
    let some arg := args[i]? | throw (dslError path ("函数参数下标越界 " ++ toString i))
    return arg
  | "var" =>
    let name ← text "name"
    let some (_, v, cost) := env.find? (fun e => e.1 == name) | throw (dslError path ("未绑定变量 " ++ name))
    charge cost
    return v
  | "let" =>
    let name ← text "name"
    if name.isEmpty then throw (dslError path "变量名不能为空")
    let before ← get
    let v ← sub "value"
    let cost := before - (← get)
    compileTerm (← field "body") args ((name, v, cost) :: env) (path ++ ".body") (depth - 1)
  | "field" => (← sub "arg").project (← text "field") (path ++ ".field")
  | "not" | "toBool" | "toTri" =>
    let arg ← sub "arg"
    let t ← arg.truth (path ++ ".arg")
    if op == "toBool" then
      if t.canUnknown then
        throw (dslError (path ++ ".arg") "toBool 需要确定的真假，输入为未确定或可能未确定。请保留三值、补充事实，或明确判断是否已核实为成立")
      if let some value := arg.fixedTruth then return .literal (.bool (value == .established))
      return .flag (fun x => t.run x == .established)
    if let some value := arg.fixedTruth then
      return .literal (serTri (if op == "not" then triNot value else value))
    if op == "not" then return .status ⟨fun x => triNot (t.run x), t.canUnknown⟩
    return .status t
  | "implies" =>
    let lhs ← sub "a"
    let rhs ← sub "b"
    let a ← lhs.truth (path ++ ".a")
    let b ← rhs.truth (path ++ ".b")
    if lhs.fixedTruth == some .negated || rhs.fixedTruth == some .established then
      return .literal (serTri .established)
    if let (some x, some y) := (lhs.fixedTruth, rhs.fixedTruth) then
      return .literal (serTri (triOr (triNot x) y))
    return .status ⟨fun s => triOr (triNot (a.run s)) (b.run s), a.canUnknown || b.canUnknown⟩
  | "if" =>
    let c ← (← sub "cond").truth (path ++ ".cond")
    let a ← sub "then"
    let b ← sub "else"
    if sameValue (← field "then") (← field "else") then return a
    return .choose c a b
  | "and" | "or" | "add" | "mul" | "sub" | "div" | "cmp" =>
    let nodes ← atPath (path ++ ".args") (RuleSandbox.BJson.asArr (← field "args"))
    if nodes.isEmpty && (op == "and" || op == "or") then throw (dslError (path ++ ".args") (op ++ " 需要非空数组"))
    let mut terms := #[]
    for v in nodes do
      let key := path ++ ".args[" ++ toString terms.size ++ "]"
      terms := terms.push (← compileTerm v args env key (depth - 1))
    if op == "cmp" then
      let [x, y] := terms.toList | throw (dslError path "cmp 需要两个操作数")
      compileComparison (← text "cmpOp") path x y
    else if op == "and" || op == "or" then
      let xs ← terms.toList.zipIdx.mapM fun (v,i) => v.truth (path ++ ".args[" ++ toString i ++ "]")
      let init : DslStatus := if op == "and" then .established else .negated
      let combine := if op == "and" then triAnd else triOr
      let fixed := terms.toList.filterMap DslTerm.fixedTruth
      let known := fixed.foldl combine init
      if fixed.length == terms.size || known == triNot init then return .literal (serTri known)
      return .status ⟨fun s => xs.foldl (fun x item => combine x (item.run s)) init, xs.any (·.canUnknown)⟩
    else compileArithmetic op path terms.toList
  | _ => throw (dslError (path ++ ".op") ("未知算子 " ++ op))

def compileDsl (dsl : Val) (args : Array (DslTerm σ α)) (target : DslTarget α) : Except String (σ → α) := do
  if let some (.str "lit") := optField dsl "op" then
    return ← finishLiteral (← atPath "$" (objField dsl "value")) target "$"
  let (v, _) ← (compileTerm dsl args [] "$" 96).run 4096
  v.finish target "$"


def parseDslProp (v : Val) : Except String Prop := do
  match ← parseTri v with
  | .established => pure True
  | .negated => pure False
  | .undetermined => throw "未确定不能作为已判定的命题"


def tagFieldStr (j : Val) : String :=
  match j with
  | .obj fs =>
    match fs.find? (fun p => p.1 == "tag") with
    | some (_, .str s) => s
    | _ => ""
  | _ => ""

def parsePropVal (j : Val) : Except String Prop :=
  match parseTri j with
  | .ok t => pure (if t == .established then True else False)
  | .error _ => .error "Prop 参数须为三值字符串或布尔值"

end RuleSandbox.Bridge
