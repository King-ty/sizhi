import Lean
import CnLaw.Kernel.LegalModel
import CnLaw.Kernel.LawSource
import CnLaw.Kernel.Organization
import CnLaw.Kernel.Basic

open Lean
open Lean.Elab
open Lean.Elab.Command
open Lean.Elab.Term
open Lean.Meta

namespace RuleSandbox.BridgeMeta

inductive TDesc where
  | nat
  | int
  | bool
  | tri
  | stringD
  | optD (inner : TDesc)
  | listD (inner : TDesc)
  | prodD (a : TDesc) (b : TDesc)
  | structD (typeName : Name) (ctorName : Name) (appTypeStr : String) (fields : List (Name × TDesc))
  | enumD (typeName : Name) (appTypeStr : String) (cases : List (String × String))
  | adtD (typeName : Name) (appTypeStr : String) (cases : List (String × String × List (String × TDesc)))
  | finD (n : Nat)
  | sumD (a : TDesc) (b : TDesc)
  | subD (base : TDesc) (predStr : String) (fullTypeStr : String)
  | funTableD (dom : TDesc) (domCases : List (String × String)) (ret : TDesc)
  | funOutD (params : List TDesc) (ret : TDesc)
  deriving Inhabited

def strHasSubstr (s sub : String) : Bool :=
  let lsub := sub.toList
  let rec go (xs : List Char) : Bool :=
    match xs with
    | [] => false
    | _ :: tl => (lsub.isPrefixOf xs) || go tl
  go s.toList

private def inferUnit (fieldName typeLabel contextText : String) : String :=
  if typeLabel != "Nat" && typeLabel != "Int" && typeLabel != "Option Nat" then "none"
  else
    let all := fieldName ++ " " ++ contextText
    if strHasSubstr all "Fen" then "fen"
    else if strHasSubstr all "Yuan" then "yuan"
    else if strHasSubstr all "Hours" || strHasSubstr all "小时" then "hour"
    else if strHasSubstr all "Months" || strHasSubstr all "个月" then "month"
    else if strHasSubstr all "工作日" || strHasSubstr all "Workday" then "workday"
    else if strHasSubstr all "Days" || strHasSubstr all "日" || strHasSubstr all "天" then "day"
    else "none"

private def shortNameStr (n : Name) : String :=
  match n with
  | .str _ s => s
  | .num _ i => toString i
  | .anonymous => "anon"

private def flattenOneLine (s : String) : String :=
  String.ofList (s.toList.map (fun c => if c == '\n' || c == '\r' then ' ' else c))

private def ppFullOneLine (e : Expr) : MetaM String := do
  let fmt ← withOptions (fun o => o.setBool `pp.fullNames true) (ppExpr e)
  return flattenOneLine fmt.pretty

private partial def hasFVarExpr (e : Expr) : Bool :=
  match e with
  | .fvar _ => true
  | .app f a => hasFVarExpr f || hasFVarExpr a
  | .forallE _ d b _ | .lam _ d b _ => hasFVarExpr d || hasFVarExpr b
  | .letE _ t v b _ => hasFVarExpr t || hasFVarExpr v || hasFVarExpr b
  | .mdata _ b | .proj _ _ b => hasFVarExpr b
  | _ => false

private partial def hasBVarBelowAux (depth k : Nat) (e : Expr) : Bool :=
  match e with
  | .bvar i => i < depth + k
  | .app f a => hasBVarBelowAux depth k f || hasBVarBelowAux depth k a
  | .forallE _ d b _ | .lam _ d b _ => hasBVarBelowAux depth k d || hasBVarBelowAux (depth + 1) k b
  | .letE _ t v b _ => hasBVarBelowAux depth k t || hasBVarBelowAux depth k v || hasBVarBelowAux (depth + 1) k b
  | .mdata _ b | .proj _ _ b => hasBVarBelowAux depth k b
  | _ => false

private def hasBVarBelow (k : Nat) (e : Expr) : Bool := hasBVarBelowAux 0 k e

private def isAsciiAlphaChar (c : Char) : Bool :=
  (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')

private def isPlainIdentChar (c : Char) : Bool :=
  isAsciiAlphaChar c || (c >= '0' && c <= '9') || c == '_' || c == '\''

private def escapeNameForSource (n : Name) : String :=
  let segEscape (s : String) : String :=
    let cs := s.toList
    let ok :=
      match cs with
      | [] => false
      | c0 :: rest => (isAsciiAlphaChar c0 || c0 == '_') && rest.all isPlainIdentChar
    if ok then s else "«" ++ s ++ "»"
  let parts := n.components.map (fun c => match c with | .str _ s => segEscape s | .num _ i => "«" ++ toString i ++ "»" | .anonymous => "_")
  String.intercalate "." parts

private def typeAppStrOf (n : Name) (args : Array Expr) : MetaM String := do
  if args.isEmpty then return escapeNameForSource n
  let mut parts : List String := []
  for a in args do
    let s ← ppFullOneLine a
    parts := parts ++ [" (" ++ s ++ ")"]
  return "(" ++ escapeNameForSource n ++ String.intercalate "" parts ++ ")"

private partial def leanTypeStr : TDesc → String
  | .nat => "Nat"
  | .int => "Int"
  | .bool => "Bool"
  | .tri => "CnLaw.Organization.FactStatus"
  | .stringD => "String"
  | .optD t => "(Option " ++ leanTypeStr t ++ ")"
  | .listD t => "(List " ++ leanTypeStr t ++ ")"
  | .prodD a b => "(Prod " ++ leanTypeStr a ++ " " ++ leanTypeStr b ++ ")"
  | .structD _ _ app _ => app
  | .enumD _ app _ => app
  | .adtD _ app _ => app
  | .finD n => "(Fin " ++ toString n ++ ")"
  | .sumD a b => "(Sum " ++ leanTypeStr a ++ " " ++ leanTypeStr b ++ ")"
  | .subD _ _ fullTypeStr => "(" ++ fullTypeStr ++ ")"
  | .funTableD dom _ ret => "(" ++ leanTypeStr dom ++ " → " ++ leanTypeStr ret ++ ")"
  | .funOutD _ _ => "Unit"

private def typeKey (t : TDesc) : String :=
  match t with
  | .structD _ _ app _ => "struct:" ++ app
  | .enumD _ app _ => "enum:" ++ app
  | .adtD _ app _ => "adt:" ++ app
  | .subD _ _ fullTypeStr => "sub:" ++ fullTypeStr
  | .funTableD dom _ ret => "ft:" ++ leanTypeStr dom ++ "->" ++ leanTypeStr ret
  | _ => ""

private partial def collectTypes (t : TDesc) (acc : List (String × TDesc)) : List (String × TDesc) :=
  let afterChildren :=
    match t with
    | .optD inner | .listD inner => collectTypes inner acc
    | .prodD a b | .sumD a b => collectTypes b (collectTypes a acc)
    | .structD _ _ _ fs => fs.foldl (fun a p => collectTypes p.2 a) acc
    | .adtD _ _ cases => cases.foldl (fun a c => match c with | (_, _, fs) => fs.foldl (fun a2 f => collectTypes f.2 a2) a) acc
    | .subD base _ _ => collectTypes base acc
    | .funTableD dom _ ret => collectTypes ret (collectTypes dom acc)
    | .funOutD ps ret => collectTypes ret (ps.foldl (fun a p => collectTypes p a) acc)
    | _ => acc
  let key := typeKey t
  if key == "" then afterChildren
  else if afterChildren.any (fun x => x.1 == key) then afterChildren
  else afterChildren ++ [(key, t)]

private def typeIdxIn (key : String) (table : List (String × TDesc)) : Nat :=
  match table with
  | [] => 0
  | h :: tl => if h.1 == key then 0 else 1 + typeIdxIn key tl

private partial def genParseFnRef (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .nat => "RuleSandbox.Bridge.parseNat"
  | .int => "RuleSandbox.Bridge.parseInt"
  | .bool => "RuleSandbox.Bridge.parseBool"
  | .tri => "RuleSandbox.Bridge.parseTri"
  | .stringD => "RuleSandbox.Bridge.parseString"
  | .optD inner => "(RuleSandbox.Bridge.parseOpt " ++ genParseFnRef inner table ++ ")"
  | .listD inner => "(RuleSandbox.Bridge.parseList " ++ genParseFnRef inner table ++ ")"
  | .prodD a b => "(RuleSandbox.Bridge.parseProd " ++ genParseFnRef a table ++ " " ++ genParseFnRef b table ++ ")"
  | .sumD a b => "(RuleSandbox.Bridge.parseSum " ++ genParseFnRef a table ++ " " ++ genParseFnRef b table ++ ")"
  | .finD n => "(RuleSandbox.Bridge.parseFin " ++ toString n ++ ")"
  | .structD _ _ _ _ => "(parseStruct_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .enumD _ _ _ => "(parseEnum_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .adtD _ _ _ => "(parseAdt_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .subD _ _ _ => "(parseSub_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funTableD _ _ _ => "(parseFunTable_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funOutD _ _ => "(fun _ => .error \"内部错误：未剥离的外提函数\")"

private partial def genSerFnRef (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .nat => "RuleSandbox.Bridge.serNat"
  | .int => "RuleSandbox.Bridge.serInt"
  | .bool => "RuleSandbox.Bridge.serBool"
  | .tri => "RuleSandbox.Bridge.serTri"
  | .stringD => "RuleSandbox.Bridge.serString"
  | .optD inner => "(RuleSandbox.Bridge.serOpt " ++ genSerFnRef inner table ++ ")"
  | .listD inner => "(RuleSandbox.Bridge.serList " ++ genSerFnRef inner table ++ ")"
  | .prodD a b => "(RuleSandbox.Bridge.serProd " ++ genSerFnRef a table ++ " " ++ genSerFnRef b table ++ ")"
  | .sumD a b => "(RuleSandbox.Bridge.serSum " ++ genSerFnRef a table ++ " " ++ genSerFnRef b table ++ ")"
  | .finD _ => "RuleSandbox.Bridge.serFin"
  | .structD _ _ _ _ => "(serStruct_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .enumD _ _ _ => "(serEnum_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .adtD _ _ _ => "(serAdt_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .subD _ _ _ => "(serSub_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funTableD _ _ _ => "(serFunTable_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funOutD _ _ => "(fun _ => RuleSandbox.BJson.Val.null)"

private def buildIfElse (conds : List String) (bodies : List String) (elseStr : String) : String :=
  let rec go (cs bs : List String) : String :=
    match cs, bs with
    | c :: ct, b :: bt => "(if " ++ c ++ " then " ++ b ++ " else " ++ go ct bt ++ ")"
    | _, _ => elseStr
  go conds bodies

private partial def outExtraParams (t : TDesc) : List TDesc :=
  match t with
  | .funOutD args ret => args ++ outExtraParams ret
  | .prodD a b => outExtraParams a ++ outExtraParams b
  | .optD inner | .listD inner => outExtraParams inner
  | _ => []

private partial def flatOutDesc (t : TDesc) : TDesc :=
  match t with
  | .funOutD _ ret => flatOutDesc ret
  | .prodD a b => .prodD (flatOutDesc a) (flatOutDesc b)
  | .optD inner => .optD (flatOutDesc inner)
  | .listD inner => .listD (flatOutDesc inner)
  | other => other

private partial def buildFlatVal (t : TDesc) (valStr : String) (paramVars : List String) (depth : Nat) : String :=
  match t with
  | .funOutD args ret =>
    let used := paramVars.take args.length
    let rest := paramVars.drop args.length
    let app := "(" ++ valStr ++ (if used.isEmpty then "" else " " ++ String.intercalate " " used) ++ ")"
    buildFlatVal ret app rest (depth + 1)
  | .prodD a b =>
    let k := (outExtraParams a).length
    let pa := paramVars.take k
    let pb := paramVars.drop k
    "(" ++ buildFlatVal a ("(" ++ valStr ++ ").1") pa depth ++ ", " ++ buildFlatVal b ("(" ++ valStr ++ ").2") pb depth ++ ")"
  | .optD inner =>
    let pv := paramVars.take (outExtraParams inner).length
    let fn := "elm" ++ toString depth
    "(Option.map (fun " ++ fn ++ " => " ++ buildFlatVal inner fn pv (depth + 1) ++ ") " ++ valStr ++ ")"
  | .listD inner =>
    let pv := paramVars.take (outExtraParams inner).length
    let fn := "elm" ++ toString depth
    "(List.map (fun " ++ fn ++ " => " ++ buildFlatVal inner fn pv (depth + 1) ++ ") " ++ valStr ++ ")"
  | _ => valStr

private def genOneTableDef (idx : Nat) (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .structD stName ctor _ fs =>
    let tyStr := leanTypeStr t
    let pLines : List String :=
      ["private def parseStruct_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
      (List.range fs.length).flatMap (fun i =>
        let p := fs.getD i (Name.mkStr1 "x", .nat)
        ["  let j" ++ toString i ++ " ← RuleSandbox.Bridge.objField j \"" ++ p.1.toString ++ "\"",
         "  let v" ++ toString i ++ " ← " ++ genParseFnRef p.2 table ++ " (j" ++ toString i ++ ")"])
    let varNames := String.intercalate " " ((List.range fs.length).map (fun i => "v" ++ toString i))
    let serFields := fs.map (fun p =>
      let accessor := escapeNameForSource (stName ++ p.1)
      "(\"" ++ p.1.toString ++ "\", " ++ genSerFnRef p.2 table ++ " (" ++ accessor ++ " (v)))")
    let serDef := "private def serStruct_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " serFields ++ "]\n"
    String.intercalate "\n" (pLines ++ ["  pure (" ++ escapeNameForSource ctor ++ " " ++ varNames ++ ")", ""] ++ [serDef])
  | .enumD _ _ cases =>
    let tyStr := leanTypeStr t
    let conds := cases.map (fun c => "s == \"" ++ c.1 ++ "\"")
    let bodies := cases.map (fun c => ".ok (" ++ c.2 ++ ")")
    let elseE := ".error (\"非法枚举值（" ++ flattenOneLine tyStr ++ "）: \" ++ s)"
    let ifExpr := buildIfElse conds bodies elseE
    let parseDef := "private def parseEnum_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " :=\n  match RuleSandbox.Bridge.parseString j with\n  | .ok s => " ++ ifExpr ++ "\n  | .error e => .error e\n"
    let branches := cases.map (fun c => "| " ++ c.2 ++ " => RuleSandbox.BJson.Val.str \"" ++ c.1 ++ "\"")
    let serDef := "private def serEnum_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  match v with " ++ String.intercalate " " branches ++ "\n"
    parseDef ++ serDef
  | .adtD _ _ cases =>
    let tyStr := leanTypeStr t
    let branchDefs := cases.mapIdx (fun k c =>
      match c with
      | (_tag, ctorFull, fs) =>
        let pLines : List String :=
          ["private def parseAdt_" ++ toString idx ++ "_br_" ++ toString k ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
          (if fs.isEmpty then [] else ["  let fj ← RuleSandbox.Bridge.objField j \"fields\""]) ++
          (List.range fs.length).flatMap (fun i =>
            let f := fs.getD i ("f", .nat)
            ["  let j" ++ toString i ++ " ← RuleSandbox.Bridge.objField fj \"" ++ f.1 ++ "\"",
             "  let v" ++ toString i ++ " ← " ++ genParseFnRef f.2 table ++ " (j" ++ toString i ++ ")"])
        let varNames := String.intercalate " " ((List.range fs.length).map (fun i => "v" ++ toString i))
        let ctorCall := if fs.isEmpty then ctorFull else "(" ++ ctorFull ++ " " ++ varNames ++ ")"
        String.intercalate "\n" (pLines ++ ["  pure " ++ ctorCall, ""]))
    let conds := cases.map (fun c => "tag == \"" ++ (match c with | (t, _, _) => t) ++ "\"")
    let bodies := cases.mapIdx (fun k _ => "parseAdt_" ++ toString idx ++ "_br_" ++ toString k ++ " j")
    let ifExpr := buildIfElse conds bodies (".error (\"非法多分支类型 tag（" ++ flattenOneLine tyStr ++ "）: \" ++ tag)")
    let parseMain := "private def parseAdt_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " :=\n  match (RuleSandbox.Bridge.objField j \"tag\").bind RuleSandbox.Bridge.parseString with\n  | .ok tag => " ++ ifExpr ++ "\n  | .error e => .error e\n"
    let serBranches := cases.map (fun c =>
      match c with
      | (tag, ctorFull, fs) =>
        let vars := (List.range fs.length).map (fun i => "x" ++ toString i)
        let pat := if fs.isEmpty then ctorFull else "(" ++ ctorFull ++ " " ++ String.intercalate " " vars ++ ")"
        let fieldVals := fs.mapIdx (fun i f => "(\"" ++ f.1 ++ "\", " ++ genSerFnRef f.2 table ++ " (" ++ (vars.getD i "x0") ++ "))")
        "| " ++ pat ++ " => RuleSandbox.BJson.Val.obj [(\"tag\", RuleSandbox.BJson.Val.str \"" ++ tag ++ "\"), (\"fields\", RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " fieldVals ++ "])]")
    let serDef := "private def serAdt_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  match v with " ++ String.intercalate " " serBranches ++ "\n"
    String.intercalate "\n" branchDefs ++ parseMain ++ serDef
  | .subD base predStr _ =>
    let tyStr := leanTypeStr t
    let parseDef := "private def parseSub_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " :=\n  match " ++ genParseFnRef base table ++ " j with\n  | .ok v => (if h : (" ++ predStr ++ ") v then .ok (⟨v, h⟩) else .error \"Subtype 参数不满足谓词约束\")\n  | .error e => .error e\n"
    let serDef := "private def serSub_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  " ++ genSerFnRef base table ++ " (v.val)\n"
    parseDef ++ serDef
  | .funTableD dom domCases ret =>
    let tyStr := leanTypeStr t
    let domTyStr := leanTypeStr dom
    let pLines : List String :=
      ["private def parseFunTable_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
      domCases.mapIdx (fun k c =>
        "  let r" ++ toString k ++ " ← " ++ genParseFnRef ret table ++ " (← RuleSandbox.Bridge.objField j \"" ++ c.1 ++ "\")")
    let branches := domCases.mapIdx (fun k c => "| " ++ c.2 ++ " => r" ++ toString k)
    let fnLine := "  pure (fun (x : " ++ domTyStr ++ ") => match x with " ++ String.intercalate " " branches ++ ")"
    let parseDef := String.intercalate "\n" (pLines ++ [fnLine]) ++ "\n"
    let serEntries := domCases.map (fun c => "(\"" ++ c.1 ++ "\", " ++ genSerFnRef ret table ++ " (f " ++ c.2 ++ "))")
    let serDef := "private def serFunTable_" ++ toString idx ++ " (f : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " serEntries ++ "]\n"
    parseDef ++ serDef
  | _ => ""

private partial def finiteDomainCases (d : TDesc) : Option (List (String × String)) :=
  match d with
  | .enumD _ _ cases => some cases
  | .tri => some [("established", "CnLaw.Organization.FactStatus.established"), ("negated", "CnLaw.Organization.FactStatus.negated"), ("undetermined", "CnLaw.Organization.FactStatus.undetermined")]
  | .bool => some [("true", "true"), ("false", "false")]
  | .prodD a b =>
    match finiteDomainCases a, finiteDomainCases b with
    | some as', some bs =>
      let pairs := as'.flatMap (fun ac => bs.map (fun bc => (ac.1, ac.2, bc.1, bc.2)))
      if pairs.length > 64 then none
      else
        some (pairs.map (fun p => match p with
          | (lk, le, rk, re) => (toString lk.length ++ ":" ++ lk ++ "|" ++ rk, "(" ++ le ++ ", " ++ re ++ ")")))
    | _, _ => none
  | .optD inner =>
    match finiteDomainCases inner with
    | some cs =>
      if cs.any (fun c => c.1 == "__none") then none
      else some ([("__none", "Option.none")] ++ cs.map (fun c => (c.1, "(Option.some " ++ c.2 ++ ")")))
    | none => none
  | _ => none

private partial def stripCtorLoop (numParams k i : Nat) (tyArgs : Array Expr) (cur : Expr) (acc : List (Name × TDesc)) (recFn : Nat → Expr → MetaM (Except String TDesc)) (fuel : Nat) : MetaM (Except String (List (Name × TDesc))) := do
  if i < numParams then
    match cur with
    | .forallE _ _ b _ => return ← stripCtorLoop numParams 0 (i + 1) tyArgs b acc recFn fuel
    | _ => return .error "构造器类型参数层数异常"
  else
    match cur with
    | .forallE fname d b _ =>
      if hasBVarBelow k d then
        return .error "字段类型依赖其他字段的值（依赖字段暂不支持自动转换）"
      let mkArg (j : Nat) : Expr :=
        if j < k then Expr.const ``Nat []
        else
          let pos := numParams - 1 - (j - k)
          match tyArgs[pos]? with | some e => e | none => Expr.const ``Nat []
      let argsArr := ((List.range (numParams + k)).map mkArg).toArray
      let ftSub := Expr.instantiate d argsArr
      if ftSub.hasLooseBVars then return .error "字段类型实例化后仍含松散变量"
      let sub ← recFn fuel ftSub
      match sub with
      | .error e => return .error ("字段 " ++ fname.toString ++ ": " ++ e)
      | .ok td => return ← stripCtorLoop numParams (k + 1) (i + 1) tyArgs b (acc ++ [(fname, td)]) recFn fuel
    | _ => return .ok acc

private def ctorFieldTypes (fuel numParams : Nat) (tyArgs : Array Expr) (ctorName : Name) (recFn : Nat → Expr → MetaM (Except String TDesc)) : MetaM (Except String (List (Name × TDesc))) := do
  let env ← getEnv
  let some ci := env.find? ctorName | return .error ("找不到构造器: " ++ ctorName.toString)
  return ← stripCtorLoop numParams 0 0 tyArgs ci.type [] recFn fuel

private partial def uniqueKey (used : List String) (s : String) (k : Nat) : String :=
  if used.contains s then uniqueKey used (s ++ "_" ++ toString k) (k + 1) else s

private def makeUniqueFieldKeys (fs : List (Name × TDesc)) : List (String × TDesc) :=
  let rec go (xs : List (Name × TDesc)) (idx : Nat) (used : List String) (acc : List (String × TDesc)) : List (String × TDesc) :=
    match xs with
    | [] => acc
    | (n, d) :: tl =>
      let raw := n.toString
      let cand0 := if raw == "" || raw == "_" || used.contains raw then "arg" ++ toString idx else raw
      let key := uniqueKey used cand0 0
      go tl (idx + 1) (key :: used) (acc ++ [(key, d)])
  go fs 0 [] []

private partial def describeType (fuel : Nat) (ty0 : Expr) : MetaM (Except String TDesc) := do
  if ty0.hasLooseBVars then return .error "类型含松散变量"
  match fuel with
  | 0 => return .error "类型嵌套过深（可能为递归类型）"
  | fuel + 1 =>
    let ty ← whnf ty0
    if ty.hasLooseBVars then return .error "类型化简后含松散变量"
    match ty.getAppFn with
    | .const n _ =>
      let args := ty.getAppArgs
      if n == ``Nat then return .ok .nat
      if n == ``Int then return .ok .int
      if n == ``Bool then return .ok .bool
      if n == ``String then return .ok .stringD
      if n.toString == "CnLaw.Organization.FactStatus" then return .ok .tri
      if n.toString == "optParam" || n.toString == "Lean.optParam" then
        if args.size == 2 then return ← describeType fuel args[0]!
        else return .error "optParam 参数个数异常"
      if n == ``Option && args.size == 1 then
        let inner ← describeType fuel args[0]!
        match inner with
        | .ok d => return .ok (.optD d)
        | .error e => return .error e
      if n == ``List && args.size == 1 then
        let inner ← describeType fuel args[0]!
        match inner with
        | .ok d => return .ok (.listD d)
        | .error e => return .error e
      if n == ``Prod && args.size == 2 then
        let a ← describeType fuel args[0]!
        let b ← describeType fuel args[1]!
        match a, b with
        | .ok da, .ok db => return .ok (.prodD da db)
        | .error e, _ => return .error e
        | _, .error e => return .error e
      if n == ``Sum && args.size == 2 then
        let a ← describeType fuel args[0]!
        let b ← describeType fuel args[1]!
        match a, b with
        | .ok da, .ok db => return .ok (.sumD da db)
        | .error e, _ => return .error e
        | _, .error e => return .error e
      if n == ``Fin && args.size == 1 then
        let a0 ← whnf args[0]!
        match a0 with
        | .lit (.natVal k) =>
          if k == 0 then return .error "Fin 0 为空类型，无合法输入值"
          else return .ok (.finD k)
        | _ => return .error "Fin 参数上界不是常量 Nat"
      if n == ``Subtype && args.size == 2 then
        let base ← describeType fuel args[0]!
        match base with
        | .error e => return .error e
        | .ok bd =>
          if hasFVarExpr args[1]! then return .error "Subtype 谓词含自由变量，不能独立转换"
          let predStr ← ppFullOneLine args[1]!
          let fullTypeStr ← ppFullOneLine ty
          return .ok (.subD bd predStr fullTypeStr)
      let env ← getEnv
      match getStructureInfo? env n with
      | some info =>
        let some ci := env.find? n | return .error ("找不到类型定义: " ++ n.toString)
        let .inductInfo ind := ci | return .error ("不是归纳类型: " ++ n.toString)
        match ind.ctors with
        | [ctor] =>
          if args.isEmpty then
            let mut fields : List (Name × TDesc) := []
            for fnName in info.fieldNames do
              let acc := n ++ fnName
              let some accCi := env.find? acc | return .error ("缺少字段访问器: " ++ acc.toString)
              let ft := match accCi.type with | .forallE _ _ b _ => b | other => other
              if ft.hasLooseBVars then return .error ("字段含松散变量: " ++ fnName.toString)
              let sub ← describeType fuel ft
              match sub with
              | .error e => return .error ("字段 " ++ fnName.toString ++ ": " ++ e)
              | .ok d => fields := fields ++ [(fnName, d)]
            let appStr ← typeAppStrOf n args
            return .ok (.structD n ctor appStr fields)
          else
            if args.size != ind.numParams || ind.numIndices != 0 then
              return .error ("带参结构体参数个数不匹配: " ++ n.toString)
            let fsRes ← ctorFieldTypes fuel ind.numParams args ctor describeType
            match fsRes with
            | .ok fs =>
              let appStr ← typeAppStrOf n args
              return .ok (.structD n ctor appStr fs)
            | .error e => return .error ("带参结构体 " ++ n.toString ++ ": " ++ e)
        | _ => return .error ("非单构造器结构: " ++ n.toString)
      | none =>
        match env.find? n with
        | some (.inductInfo ind) =>
          if ind.ctors.isEmpty then return .error ("空类型（0 构造器）不支持: " ++ n.toString)
          if ind.numIndices != 0 || args.size != ind.numParams then
            return .error ("暂不支持带类型参数或索引的归纳类型（个数不匹配）: " ++ n.toString)
          let mut rows : List (String × String × List (String × TDesc)) := []
          let mut maxFields := 0
          let mut failed : Option String := none
          for c in ind.ctors do
            if failed.isNone then
              let fsRes ← ctorFieldTypes fuel ind.numParams args c describeType
              match fsRes with
              | .error e => failed := some e
              | .ok fs =>
                let fieldsJson := makeUniqueFieldKeys fs
                let tag := shortNameStr c
                let ctorFull := escapeNameForSource c
                rows := rows ++ [(tag, ctorFull, fieldsJson)]
                if fs.length > maxFields then maxFields := fs.length
          match failed with
          | some e => return .error ("类型 " ++ n.toString ++ " 构造器解析失败: " ++ e)
          | none =>
            if maxFields == 0 then
              let enumCases := rows.map (fun r => match r with | (tag, full, _) => (tag, full))
              let appStr ← typeAppStrOf n args
              return .ok (.enumD n appStr enumCases)
            else
              let appStr ← typeAppStrOf n args
              return .ok (.adtD n appStr rows)
        | _ =>
          return .error ("非支持类型（非基础类型/非结构体/非归纳）: " ++ n.toString)
    | _ =>
      match ty with
      | .forallE _ d b _ =>
        if b.hasLooseBVars then return .error "依赖函数类型（返回类型依赖参数值）不支持自动真值表转换"
        let domRes ← describeType fuel d
        match domRes with
        | .error e => return .error ("函数定义域类型: " ++ e)
        | .ok domD =>
          match finiteDomainCases domD with
          | none => return .error ("函数定义域非有限可枚举类型，不能用真值表无损表示: " ++ leanTypeStr domD)
          | some domCases =>
            let retRes ← describeType fuel b
            match retRes with
            | .ok retD => return .ok (.funTableD domD domCases retD)
            | .error e => return .error ("函数返回值类型: " ++ e)
      | _ => return .error "复杂类型表达式"

private partial def collectExplicitPiArgs (fuel : Nat) (ty : Expr) : MetaM (Except String (List Expr × Expr)) := do
  match fuel with
  | 0 => return .error "参数层数过多"
  | fuel + 1 =>
    let ty ← whnf ty
    match ty with
    | .forallE _ d b bi =>
      if d.hasLooseBVars || b.hasLooseBVars then return .error "含依赖参数类型"
      let rest ← collectExplicitPiArgs fuel b
      match rest with
      | .error e => return .error e
      | .ok (ds, out) =>
        if bi == BinderInfo.default then return .ok (d :: ds, out)
        else return .ok (ds, out)
    | _ => return .ok ([], ty)

private partial def describeOutType (fuel : Nat) (ty0 : Expr) : MetaM (Except String TDesc) := do
  if ty0.hasLooseBVars then return .error "返回类型含松散变量"
  match fuel with
  | 0 => return .error "返回类型嵌套过深"
  | fuel + 1 =>
    let ty ← whnf ty0
    if ty.hasLooseBVars then return .error "返回类型化简后含松散变量"
    match ty with
    | .forallE _ _ _ _ =>
      let bndRes ← collectExplicitPiArgs 20 ty
      match bndRes with
      | .error e => return .error e
      | .ok (ds, baseRet) =>
        if ds.isEmpty then return .error "返回值函数无显式参数可外提"
        let mut paramDescs : List TDesc := []
        let mut failed : Option String := none
        for aty in ds do
          if failed.isNone then
            let sub ← describeType fuel aty
            match sub with
            | .error e => failed := some e
            | .ok td => paramDescs := paramDescs ++ [td]
        match failed with
        | some e => return .error ("返回值外提参数类型: " ++ e)
        | none =>
          let retRes ← describeOutType fuel baseRet
          match retRes with
          | .ok rd => return .ok (.funOutD paramDescs rd)
          | .error e => return .error e
    | _ =>
      match ty.getAppFn with
      | .const n _ =>
        let args := ty.getAppArgs
        if n == ``Prod && args.size == 2 then
          let a ← describeOutType fuel args[0]!
          let b ← describeOutType fuel args[1]!
          return match a, b with
            | .ok da, .ok db => .ok (.prodD da db)
            | .error e, _ => .error e
            | _, .error e => .error e
        if n == ``Option && args.size == 1 then
          let inner ← describeOutType fuel args[0]!
          return match inner with | .ok d => .ok (.optD d) | .error e => .error e
        if n == ``List && args.size == 1 then
          let inner ← describeOutType fuel args[0]!
          return match inner with | .ok d => .ok (.listD d) | .error e => .error e
        return ← describeType (fuel + 1) ty0
      | _ => return ← describeType (fuel + 1) ty0

private partial def paramFieldJson (fname : String) (d : TDesc) (ctx : String) : Json :=
  match d with
  | .nat => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Nat"), ("kind", Json.str "int"), ("leanType", Json.str "Nat"), ("unit", Json.str (inferUnit fname "Nat" ctx))]
  | .int => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Int"), ("kind", Json.str "int"), ("leanType", Json.str "Int"), ("unit", Json.str (inferUnit fname "Int" ctx))]
  | .bool => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Bool"), ("kind", Json.str "bool"), ("unit", Json.str "none")]
  | .tri => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "FactStatus"), ("kind", Json.str "tri"), ("unit", Json.str "none")]
  | .stringD => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "String"), ("kind", Json.str "string"), ("unit", Json.str "none")]
  | .optD .nat => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Option Nat"), ("kind", Json.str "option-int"), ("unit", Json.str (inferUnit fname "Option Nat" ctx)), ("item", paramFieldJson "item" .nat ctx)]
  | .optD inner =>
    let sub := paramFieldJson "item" inner ctx
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (leanTypeStr (.optD inner))), ("kind", Json.str "option"), ("unit", Json.str "none"), ("item", sub)]
  | .listD inner =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (leanTypeStr (.listD inner))), ("kind", Json.str "list"), ("unit", Json.str "none"), ("element", paramFieldJson "item" inner ctx)]
  | .prodD a b =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (leanTypeStr (.prodD a b))), ("kind", Json.str "tuple"), ("unit", Json.str "none"), ("items", Json.arr #[paramFieldJson "a" a ctx, paramFieldJson "b" b ctx])]
  | .structD _ _ _ fs =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "struct"), ("kind", Json.str "struct"), ("unit", Json.str "none"), ("fields", Json.arr (fs.toArray.map (fun p => paramFieldJson p.1.toString p.2 ctx)))]
  | .enumD tn _ cases =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "enum"), ("unit", Json.str "none"), ("values", Json.arr (cases.toArray.map (fun c => Json.str c.1)))]
  | .adtD tn _ cases =>
    let cj := Json.arr (cases.toArray.map (fun c =>
      match c with
      | (tag, _full, fs) => Lean.Json.mkObj [("tag", Json.str tag), ("fields", Json.arr (fs.toArray.map (fun f => paramFieldJson f.1 f.2 ctx)))]))
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "adt"), ("unit", Json.str "none"), ("cases", cj)]
  | .finD n =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str ("Fin " ++ toString n)), ("kind", Json.str "fin"), ("size", toJson n), ("unit", Json.str "none")]
  | .sumD a b =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (leanTypeStr (.sumD a b))), ("kind", Json.str "sum"), ("unit", Json.str "none"), ("left", paramFieldJson "left" a ctx), ("right", paramFieldJson "right" b ctx)]
  | .subD base _ _ => paramFieldJson fname base ctx
  | .funTableD _ domCases ret =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (flattenOneLine (leanTypeStr d))), ("kind", Json.str "fun-table"), ("unit", Json.str "none"), ("domainKeys", Json.arr (domCases.toArray.map (fun c => Json.str c.1))), ("ret", paramFieldJson "item" ret ctx)]
  | .funOutD _ _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "other"), ("kind", Json.str "other"), ("unit", Json.str "none")]

private def paramSpecJson (d : TDesc) (idx : Nat) (ctx factHint : String) : Json :=
  let base := paramFieldJson ("p" ++ toString idx) d ctx
  let baseWithIdx := match base with
    | .obj fields => Lean.Json.mkObj (("index", toJson idx) :: fields.toList)
    | other => other
  if factHint.isEmpty then baseWithIdx
  else match baseWithIdx with
    | .obj fields => Lean.Json.mkObj (("factHint", Json.str factHint) :: fields.toList)
    | other => other

private partial def resultSpecJson (d : TDesc) : Json :=
  match d with
  | .tri => Lean.Json.mkObj [("typeLabel", Json.str "FactStatus"), ("kind", Json.str "tri")]
  | .bool => Lean.Json.mkObj [("typeLabel", Json.str "Bool"), ("kind", Json.str "bool")]
  | .nat => Lean.Json.mkObj [("typeLabel", Json.str "Nat"), ("kind", Json.str "nat")]
  | .int => Lean.Json.mkObj [("typeLabel", Json.str "Int"), ("kind", Json.str "int")]
  | .stringD => Lean.Json.mkObj [("typeLabel", Json.str "String"), ("kind", Json.str "string")]
  | .optD .nat => Lean.Json.mkObj [("typeLabel", Json.str "Option Nat"), ("kind", Json.str "option-int")]
  | .optD inner => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.optD inner))), ("kind", Json.str "option"), ("item", resultSpecJson inner)]
  | .listD inner => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.listD inner))), ("kind", Json.str "list"), ("element", resultSpecJson inner)]
  | .prodD a b => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.prodD a b))), ("kind", Json.str "tuple"), ("items", Json.arr #[resultSpecJson a, resultSpecJson b])]
  | .structD _ _ _ fs =>
    let triNames := (fs.filter (fun p => match p.2 with | .tri => true | _ => false)).map (fun p => p.1.toString)
    let hasViolated := triNames.any (fun s => s == "violated")
    let hint := if hasViolated then Json.str "violated" else match triNames with | [one] => Json.str one | _ => Json.null
    Lean.Json.mkObj [
      ("typeLabel", Json.str "struct"),
      ("kind", Json.str "struct"),
      ("fields", Json.arr (fs.toArray.map (fun p => Json.str p.1.toString))),
      ("triFields", Json.arr (triNames.toArray.map Json.str)),
      ("triField", hint)
    ]
  | .enumD tn _ cases => Lean.Json.mkObj [("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "enum"), ("values", Json.arr (cases.toArray.map (fun c => Json.str c.1)))]
  | .adtD tn _ _ => Lean.Json.mkObj [("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "adt")]
  | .finD n => Lean.Json.mkObj [("typeLabel", Json.str ("Fin " ++ toString n)), ("kind", Json.str "nat")]
  | .sumD _ _ => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr d)), ("kind", Json.str "sum")]
  | .subD base _ _ => resultSpecJson base
  | .funTableD _ _ ret => Lean.Json.mkObj [("typeLabel", Json.str (flattenOneLine (leanTypeStr d))), ("kind", Json.str "fun-table"), ("ret", resultSpecJson ret)]
  | .funOutD _ _ => Lean.Json.mkObj [("typeLabel", Json.str "other"), ("kind", Json.str "other")]

private structure ModelEntry where
  name : Name
  modelId : String
  modName : String
  index : Nat
  paramDescs : List TDesc
  origParamCount : Nat
  origOutDesc : TDesc
  outDesc : TDesc

private def chunksOfFuel (fuel : Nat) (n : Nat) (l : List α) : List (List α) :=
  match fuel with
  | 0 => []
  | fuel + 1 => if l.isEmpty then [] else l.take n :: chunksOfFuel fuel n (l.drop n)

private structure RawSup where
  baseJson : Json
  entry : ModelEntry

private def generateBatchWrapperSource (nsName : String) (_importMods : List String) (entries : List ModelEntry) : String :=
  let usedMods := entries.foldl (fun acc e => if acc.contains e.modName then acc else acc ++ [e.modName]) []
  let importLines := String.intercalate "\n" (["import BJson", "import BridgeRuntime"] ++ (usedMods.map (fun m => "import " ++ m))) ++ "\nset_option linter.unusedVariables false\nset_option maxRecDepth 200000"
  let typeTable := entries.foldl (fun acc e =>
    let afterP := e.paramDescs.foldl (fun a t => collectTypes t a) acc
    collectTypes e.outDesc afterP) []
  let typeDefs := String.intercalate "\n" (typeTable.mapIdx (fun idx item => genOneTableDef idx item.2 typeTable))
  let runDefs := entries.map (fun e =>
    let n := e.paramDescs.length
    let n0 := e.origParamCount
    let letLines := e.paramDescs.mapIdx (fun i d =>
      "    let v" ++ toString i ++ " ← " ++ genParseFnRef d typeTable ++ " (args[" ++ toString i ++ "]!)")
    let firstVars := String.intercalate " " ((List.range n0).map (fun i => "v" ++ toString i))
    let extraVars := ((List.range n).map (fun i => "v" ++ toString i)).drop n0
    let refStr := escapeNameForSource e.name
    let baseCall := if n0 == 0 then "(" ++ refStr ++ ").expected" else "((" ++ refStr ++ ").expected " ++ firstVars ++ ")"
    let flatExpr := buildFlatVal e.origOutDesc "rawOut" extraVars 0
    let body := [
      "def run_" ++ toString e.index ++ " (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=",
      "  if args.size != " ++ toString n ++ " then .error (\"参数个数应为 " ++ toString n ++ "，实收 \" ++ toString args.size)",
      "  else do"
    ] ++ letLines ++ [
      "    let rawOut := " ++ baseCall,
      "    let flatOut := " ++ flatExpr,
      "    pure (" ++ genSerFnRef e.outDesc typeTable ++ " flatOut)",
      ""
    ]
    String.intercalate "\n" body)
  importLines ++ "\n\nnamespace " ++ nsName ++ "\n\nopen RuleSandbox.BJson\n\n" ++ typeDefs ++ "\n" ++ String.intercalate "\n" runDefs ++ "\nend " ++ nsName ++ "\n"

private def lawStrOf (l : CnLaw.LawSource.LawIdentity) : String :=
  match l with
  | .registered id => id
  | .pending k _ => "pending:" ++ k

private def artStrOf (a : CnLaw.ArticleId) : String :=
  toString a.base ++ (
    match a.extension with
    | .plain => ""
    | .inserted n _ => "_" ++ toString n
    | .dotted d _ => "." ++ d)

def metaJsonOfModel {α : Type} (m : CnLaw.LegalModel α) : String :=
  let src := m.reading.source
  let pr := src.provision
  Json.compress (Json.mkObj [
    ("lawId", Json.str (lawStrOf pr.law)),
    ("edition", Json.str pr.edition),
    ("article", Json.str (artStrOf pr.article)),
    ("paragraph", Json.str pr.paragraph),
    ("quote", Json.str src.quotation),
    ("conclusion", Json.str m.reading.conclusion),
    ("scopeNote", Json.str m.reading.scopeNote),
    ("externalFactsArr", Json.arr (m.reading.externalFacts.toArray.map Json.str)),
    ("externalFacts", Json.str (String.intercalate "；" m.reading.externalFacts))
  ])

def namespaceNameOf (batchTag : String) : String :=
  "RuleSandbox.Batch_" ++ batchTag

def moduleNameOf (batchTag : String) : String :=
  "Batch_" ++ batchTag

unsafe def extractOneModel (n : Name) (ci : ConstantInfo) (mname : String) : TermElabM (Json × Option ModelEntry) := do
  let metaExpr ← mkAppM `RuleSandbox.BridgeMeta.metaJsonOfModel #[mkConst n]
  let metaRes ← Lean.Meta.evalExpr String (mkConst ``String) metaExpr
  let metaParsed := match Lean.Json.parse metaRes with | .ok j => j | .error _ => Json.mkObj []
  let (lawId, edition, article, paragraph, quote, conclusion, scopeNote, extFacts, extArr) :=
    match metaParsed with
    | .obj o =>
      let gs := fun k => match o.get? k with | some (.str s) => s | _ => ""
      let ga := match o.get? "externalFactsArr" with | some (.arr a) => a | _ => #[]
      (gs "lawId", gs "edition", gs "article", gs "paragraph", gs "quote", gs "conclusion", gs "scopeNote", gs "externalFacts", ga)
    | _ => ("", "", "", "", "", "", "", "", #[])
  let ctxText := quote ++ " " ++ conclusion ++ " " ++ extFacts
  let mut reason := ""
  let mut paramsJson := Json.arr #[]
  let mut resultJson := Lean.Json.mkObj []
  let mut allParamDescs : List TDesc := []
  let mut origParamCount := 0
  let mut origOutDesc : TDesc := .tri
  let mut outDesc : TDesc := .tri
  let mut isOk := false

  match ci.type.getAppArgs with
  | #[alphaExpr] =>
    match ← collectExplicitPiArgs 40 alphaExpr with
    | .error e => reason := e
    | .ok (argTys, outTy) =>
      let mut ds : List TDesc := []
      let mut okAll := true
      for aty in argTys do
        if okAll then
          let d ← describeType 16 aty
          match d with
          | .error e =>
            okAll := false
            reason := e
          | .ok desc => ds := ds ++ [desc]
      if okAll then
        let od ← describeOutType 16 outTy
        match od with
        | .error e => reason := e
        | .ok outD =>
          let extra := outExtraParams outD
          let allP := ds ++ extra
          if allP.length > 32 then
            reason := "参数总数过多（含外提 >32）"
          else
            isOk := true
            allParamDescs := allP
            origParamCount := ds.length
            origOutDesc := outD
            outDesc := flatOutDesc outD
            let pj := allP.mapIdx (fun i d =>
              let hint := if i < ds.length && extArr.size == ds.length then (match extArr[i]? with | some (.str s) => s | _ => "") else ""
              paramSpecJson d i ctxText hint)
            paramsJson := Json.arr pj.toArray
            resultJson := resultSpecJson outDesc
  | _ => reason := "非标准 LegalModel 类型参数"

  if isOk then
    let entry : ModelEntry := { name := n, modelId := n.toString, modName := mname, index := 0, paramDescs := allParamDescs, origParamCount := origParamCount, origOutDesc := origOutDesc, outDesc := outDesc }
    pure (Lean.Json.mkObj [
      ("id", Json.str n.toString),
      ("module", Json.str mname),
      ("name", Json.str n.toString),
      ("lawId", Json.str lawId),
      ("edition", Json.str edition),
      ("article", Json.str article),
      ("paragraph", Json.str paragraph),
      ("quote", Json.str quote),
      ("conclusion", Json.str conclusion),
      ("scopeNote", Json.str scopeNote),
      ("externalFacts", Json.str extFacts),
      ("typeSupported", Json.bool true),
      ("params", paramsJson),
      ("result", resultJson)
    ], some entry)
  else
    pure (Lean.Json.mkObj [
      ("id", Json.str n.toString),
      ("module", Json.str mname),
      ("name", Json.str n.toString),
      ("lawId", Json.str lawId),
      ("article", Json.str article),
      ("typeSupported", Json.bool false),
      ("skipReason", Json.str reason)
    ], none)

private def collectModelConsts (modNames : List String) : TermElabM (Array (Name × ConstantInfo × String)) := do
  let env ← getEnv
  let modSet : Std.HashSet String := modNames.foldl (fun s m => s.insert m) {}
  let mut consts : Array (Name × ConstantInfo × String) := #[]
  for (n, ci) in env.constants.toList do
    if !ci.isDefinition then continue
    if n.toString.startsWith "_private" || n.toString.startsWith "_root_" then continue
    let some midx := env.getModuleIdxFor? n | continue
    let mname := (env.header.moduleNames[midx.toNat]!).toString
    if !modSet.contains mname then continue
    match ci.type.getAppFn with
    | .const h _ =>
      if h.toString == "CnLaw.LegalModel" then
        consts := consts.push (n, ci, mname)
    | _ => pure ()
  return consts

private unsafe def runExtractImpl (modNames : List String) (metaOutPath : String) (wrapperOutDir : String) (batchTag : String) : TermElabM Unit := do
  let consts ← collectModelConsts modNames
  let mut nonSupItems : Array Json := #[]
  let mut supRecords : List RawSup := []

  for (n, ci, mname) in consts do
    let pair : Json × Option ModelEntry ← try
      extractOneModel n ci mname
    catch _ =>
      pure (Lean.Json.mkObj [
        ("id", Json.str n.toString),
        ("module", Json.str mname),
        ("name", Json.str n.toString),
        ("lawId", Json.str ""),
        ("article", Json.str ""),
        ("typeSupported", Json.bool false),
        ("skipReason", Json.str "提取过程抛出 Lean 异常（已隔离跳过该模型，不阻塞整批）")
      ], none)
    match pair.2 with
    | some e => supRecords := supRecords ++ [{ baseJson := pair.1, entry := e }]
    | none => nonSupItems := nonSupItems.push pair.1

  IO.FS.createDirAll wrapperOutDir
  let wrapSize := 50
  let chunks := chunksOfFuel (supRecords.length + 1) wrapSize supRecords
  let mut metaOut : Array Json := nonSupItems
  let mut ciIdx := 0
  for chunkList in chunks do
    let subTag := s!"{batchTag}_w{ciIdx}"
    let entries : List ModelEntry := chunkList.mapIdx (fun idx r => { r.entry with index := idx })
    let nsName := namespaceNameOf subTag
    let wrapFile := wrapperOutDir ++ "/Batch_" ++ subTag ++ ".lean"
    IO.FS.writeFile wrapFile (generateBatchWrapperSource nsName [] entries)
    let chunkJsons := chunkList.mapIdx (fun idx r =>
      let objFields := match r.baseJson with | .obj o => o.toList | _ => []
      Lean.Json.mkObj (("localRunIdx", toJson idx) :: ("batchTag", Json.str subTag) :: objFields))
    metaOut := metaOut ++ chunkJsons.toArray
    ciIdx := ciIdx + 1

  IO.FS.writeFile metaOutPath (Json.compress (Json.arr metaOut))
  IO.println s!"BRIDGE_BATCH tag={batchTag} supported={supRecords.length} wrappers={chunks.length} totalCandidates={nonSupItems.size + supRecords.length}"

unsafe def runBatchExtraction (modNames : List String) (metaOutPath : String) (wrapperOutDir : String) (batchTag : String) : TermElabM Unit :=
  runExtractImpl modNames metaOutPath wrapperOutDir batchTag

unsafe def runModelListExtraction (modNames : List String) (modelIds : List String) (newBatchTag : String) (metaOutPath : String) (wrapperOutDir : String) : TermElabM Unit := do
  let allConsts ← collectModelConsts modNames
  let mut nonSupItems : Array Json := #[]
  let mut supRecords : List RawSup := []
  for mid in modelIds do
    let found := allConsts.find? (fun (n, _, _) => n.toString == mid)
    match found with
    | none =>
      nonSupItems := nonSupItems.push (Lean.Json.mkObj [("id", Json.str mid), ("typeSupported", Json.bool false), ("skipReason", Json.str "隔离重提取时未找到模型常量")])
    | some (n, ci, mname) =>
      let pair : Json × Option ModelEntry ← try
        extractOneModel n ci mname
      catch _ =>
        pure (Lean.Json.mkObj [("id", Json.str mid), ("module", Json.str mname), ("typeSupported", Json.bool false), ("skipReason", Json.str "隔离重提取时元程序异常")], none)
      match pair.2 with
      | some e => supRecords := supRecords ++ [{ baseJson := pair.1, entry := e }]
      | none =>
        let objFields := match pair.1 with | .obj o => o.toList | _ => []
        nonSupItems := nonSupItems.push (Lean.Json.mkObj objFields)
  IO.FS.createDirAll wrapperOutDir
  let entries : List ModelEntry := supRecords.mapIdx (fun idx r => { r.entry with index := idx })
  let nsName := namespaceNameOf newBatchTag
  let wrapFile := wrapperOutDir ++ "/Batch_" ++ newBatchTag ++ ".lean"
  IO.FS.writeFile wrapFile (generateBatchWrapperSource nsName [] entries)
  let metaSup := supRecords.mapIdx (fun idx r =>
    let objFields := match r.baseJson with | .obj o => o.toList | _ => []
    Lean.Json.mkObj (("localRunIdx", toJson idx) :: ("batchTag", Json.str newBatchTag) :: objFields))
  let metaAll := nonSupItems ++ (metaSup.toArray)
  IO.FS.writeFile metaOutPath (Json.compress (Json.arr metaAll))

end RuleSandbox.BridgeMeta
