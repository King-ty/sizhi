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

def parseList (inner : Val → Except String α) (j : Val) : Except String (List α) :=
  match j with
  | .arr xs => xs.toList.mapM inner
  | _ => .error "List 参数必须是 JSON 数组"

def serList (ser : α → Val) (xs : List α) : Val :=
  Val.arr (xs.toArray.map ser)

def parseProd (fa : Val → Except String α) (fb : Val → Except String β) (j : Val) : Except String (α × β) :=
  match j with
  | .arr xs =>
    if xs.size == 2 then do
      let a ← fa xs[0]!
      let b ← fb xs[1]!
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
    let a ← fa valJ
    pure (Sum.inl a)
  else if tag == "inr" then
    let b ← fb valJ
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
  | .error e => RuleSandbox.BJson.toStr (Val.obj [("ok", Val.bool false), ("error", Val.str e)])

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

private partial def evalLogicNode (n : Val) (results : Val) (fuel : Nat) : Except String CnLaw.Organization.FactStatus :=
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


-- JSON 公式 DSL（用于外部传入无限定义域函数参数）：全部求值由本文件的纯 Lean 代码执行。
def dslSupportedOps : List String :=
  ["lit", "arg", "var", "let", "field", "not", "and", "or", "implies", "cmp", "if", "add", "sub", "mul", "div", "toBool", "toTri"]

private partial def validateDslLoop (dsl : Val) (numArgs : Nat) (bound : List String) (fuel : Nat) : Except String Unit := do
  if fuel == 0 then throw "公式校验深度超出预算"
  let op ← parseString (← objField dsl "op")
  if !(dslSupportedOps.contains op) then throw ("不支持的公式算子 op: " ++ op)
  match op with
  | "lit" => pure ()
  | "arg" =>
    let idx ← parseNat (← objField dsl "index")
    if idx < numArgs then pure () else throw ("arg 索引超出函数参数个数: " ++ toString idx)
  | "var" =>
    let name ← parseString (← objField dsl "name")
    if bound.contains name then pure () else throw ("公式引用了未绑定变量: " ++ name)
  | "let" =>
    let name ← parseString (← objField dsl "name")
    validateDslLoop (← objField dsl "value") numArgs bound (fuel - 1)
    validateDslLoop (← objField dsl "body") numArgs (name :: bound) (fuel - 1)
  | "field" =>
    let _ := (← parseString (← objField dsl "field"))
    validateDslLoop (← objField dsl "arg") numArgs bound (fuel - 1)
  | "not" | "toBool" | "toTri" =>
    validateDslLoop (← objField dsl "arg") numArgs bound (fuel - 1)
  | "and" | "or" | "add" | "sub" | "mul" | "div" =>
    let arr ← RuleSandbox.BJson.asArr (← objField dsl "args")
    for child in arr do
      validateDslLoop child numArgs bound (fuel - 1)
  | "implies" =>
    validateDslLoop (← objField dsl "a") numArgs bound (fuel - 1)
    validateDslLoop (← objField dsl "b") numArgs bound (fuel - 1)
  | "cmp" =>
    let cmpOp ← parseString (← objField dsl "cmpOp")
    if !(["==", "!=", "<", "<=", ">", ">="].contains cmpOp) then throw ("不支持的 cmpOp: " ++ cmpOp)
    let subArgs ← RuleSandbox.BJson.asArr (← objField dsl "args")
    if subArgs.size != 2 then throw "cmp 的 args 必须恰好 2 个操作数"
    for child in subArgs do
      validateDslLoop child numArgs bound (fuel - 1)
  | "if" =>
    validateDslLoop (← objField dsl "cond") numArgs bound (fuel - 1)
    validateDslLoop (← objField dsl "then") numArgs bound (fuel - 1)
    validateDslLoop (← objField dsl "else") numArgs bound (fuel - 1)
  | _ => throw ("未知公式算子: " ++ op)

def parseFnExprDsl (j : Val) (numArgs : Nat) : Except String Val := do
  validateDslLoop j numArgs [] 1000
  pure j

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

private def evalDslCmp (cmpOp : String) (a b : Val) : Except String Val := do
  match cmpOp with
  | "==" => pure (serTri (if sameValue a b then .established else .negated))
  | "!=" => pure (serTri (if !(sameValue a b) then .established else .negated))
  | _ =>
    let x ← parseInt a
    let y ← parseInt b
    let ok :=
      if cmpOp == "<" then x < y
      else if cmpOp == "<=" then x ≤ y
      else if cmpOp == ">" then x > y
      else x ≥ y
    pure (serTri (if ok then .established else .negated))

partial def evalDsl (dsl : Val) (fnArgs : Array Val) (env : List (String × Val)) (fuel : Nat) : Except String Val := do
  if fuel == 0 then throw "公式求值步数超出预算"
  let op ← parseString (← objField dsl "op")
  match op with
  | "lit" => objField dsl "value"
  | "arg" =>
    let idx ← parseNat (← objField dsl "index")
    if idx < fnArgs.size then pure fnArgs[idx]! else throw "arg 索引超出运行时参数数组"
  | "var" =>
    let name ← parseString (← objField dsl "name")
    match env.find? (fun p => p.1 == name) with
    | some p => pure p.2
    | none => throw ("未绑定变量: " ++ name)
  | "let" =>
    let name ← parseString (← objField dsl "name")
    let vVal ← evalDsl (← objField dsl "value") fnArgs env (fuel - 1)
    evalDsl (← objField dsl "body") fnArgs ((name, vVal) :: env) (fuel - 1)
  | "field" =>
    let fname ← parseString (← objField dsl "field")
    let v ← evalDsl (← objField dsl "arg") fnArgs env (fuel - 1)
    match v with
    | .null => pure .null
    | _ => objField v fname
  | "not" =>
    let t ← parseTri (← evalDsl (← objField dsl "arg") fnArgs env (fuel - 1))
    pure (serTri (triNot t))
  | "toBool" =>
    let v ← evalDsl (← objField dsl "arg") fnArgs env (fuel - 1)
    match v with
    | .bool b => pure (.bool b)
    | _ =>
      let t ← parseTri v
      pure (.bool (t == .established))
  | "toTri" =>
    let v ← evalDsl (← objField dsl "arg") fnArgs env (fuel - 1)
    match v with
    | .bool true => pure (serTri .established)
    | .bool false => pure (serTri .negated)
    | _ =>
      let t ← parseTri v
      pure (serTri t)
  | "and" =>
    let arr ← RuleSandbox.BJson.asArr (← objField dsl "args")
    let mut acc : CnLaw.Organization.FactStatus := .established
    for child in arr do
      let t ← parseTri (← evalDsl child fnArgs env (fuel - 1))
      acc := triAnd acc t
    pure (serTri acc)
  | "or" =>
    let arr ← RuleSandbox.BJson.asArr (← objField dsl "args")
    let mut acc : CnLaw.Organization.FactStatus := .negated
    for child in arr do
      let t ← parseTri (← evalDsl child fnArgs env (fuel - 1))
      acc := triOr acc t
    pure (serTri acc)
  | "implies" =>
    let a ← parseTri (← evalDsl (← objField dsl "a") fnArgs env (fuel - 1))
    let b ← parseTri (← evalDsl (← objField dsl "b") fnArgs env (fuel - 1))
    pure (serTri (triOr (triNot a) b))
  | "cmp" =>
    let cmpOp ← parseString (← objField dsl "cmpOp")
    let arr ← RuleSandbox.BJson.asArr (← objField dsl "args")
    if arr.size != 2 then throw "cmp args 长度须为 2"
    let a ← evalDsl arr[0]! fnArgs env (fuel - 1)
    let b ← evalDsl arr[1]! fnArgs env (fuel - 1)
    evalDslCmp cmpOp a b
  | "if" =>
    let cv ← evalDsl (← objField dsl "cond") fnArgs env (fuel - 1)
    match cv with
    | .bool true => evalDsl (← objField dsl "then") fnArgs env (fuel - 1)
    | .bool false => evalDsl (← objField dsl "else") fnArgs env (fuel - 1)
    | _ =>
      let t ← parseTri cv
      match t with
      | .established => evalDsl (← objField dsl "then") fnArgs env (fuel - 1)
      | .negated => evalDsl (← objField dsl "else") fnArgs env (fuel - 1)
      | .undetermined =>
        let tv ← evalDsl (← objField dsl "then") fnArgs env (fuel - 1)
        let ev ← evalDsl (← objField dsl "else") fnArgs env (fuel - 1)
        if sameValue tv ev then pure tv else pure (serTri .undetermined)
  | "add" | "sub" | "mul" | "div" =>
    let arr ← RuleSandbox.BJson.asArr (← objField dsl "args")
    let nums ← arr.toList.mapM (fun x => do let v ← evalDsl x fnArgs env (fuel - 1); parseInt v)
    let res : Int :=
      match op, nums with
      | "add", a :: b :: _ => a + b
      | "sub", a :: b :: _ => a - b
      | "mul", a :: b :: _ => a * b
      | "div", a :: b :: _ => a / b
      | "add", [a] => a
      | _, _ => 0
    pure (Val.num res)
  | _ => throw ("未知公式算子: " ++ op)

def runDslInto {α : Type} (fallback : α) (parser : Val → Except String α) (dsl : Val) (args : Array Val) : α :=
  match evalDsl dsl args [] 10000 with
  | .ok resJ =>
    match parser resJ with
    | .ok v => v
    | .error _ => fallback
  | .error _ => fallback


def tagFieldStr (j : Val) : String :=
  match j with
  | .obj fs =>
    match fs.find? (fun p => p.1 == "tag") with
    | some (_, .str s) => s
    | _ => ""
  | _ => ""

def evalDslReturnsTrue (dsl : Val) (args : Array Val) : Bool :=
  match evalDsl dsl args [] 10000 with
  | .ok v =>
    match parseTri v with
    | .ok t => t == .established
    | .error _ => false
  | .error _ => false

def evalDslPropVal (dsl : Val) (args : Array Val) : Prop :=
  if evalDslReturnsTrue dsl args then True else False

def parsePropVal (j : Val) : Except String Prop :=
  match parseTri j with
  | .ok t => pure (if t == .established then True else False)
  | .error _ => .error "Prop 参数须为三值字符串或布尔值"

end RuleSandbox.Bridge
