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

end RuleSandbox.Bridge
