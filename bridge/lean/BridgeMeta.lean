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
  | structD (typeName : Name) (ctorName : Name) (appTypeStr : String) (fields : List (Name × TDesc)) (sampleDomainJson : List String)
  | enumD (typeName : Name) (appTypeStr : String) (cases : List (String × String))
  | adtD (typeName : Name) (appTypeStr : String) (cases : List (String × String × List (String × TDesc))) (branchSampleJson : List (List String))
  | finD (n : Nat)
  | sumD (a : TDesc) (b : TDesc)
  | subD (base : TDesc) (predStr : String) (fullTypeStr : String) (allowedTags : List String)
  | funTableD (dom : TDesc) (domCases : List (String × String)) (ret : TDesc)
  | funOutD (params : List TDesc) (ret : TDesc)
  | proofFieldD (propTemplate : String)
  | finDepD (nTemplate : String)
  | subDepD (base : TDesc) (predTemplate : String) (fullTypeTemplate : String)
  | funExprD (domDescs : List TDesc) (ret : TDesc)
  | propD (boolTmpl : String)
  | packedDepD (casesSpec : List (String × String × List (String × TDesc)))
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
  let fmt ← withOptions (fun o =>
    let o1 := o.setBool `pp.fullNames true
    let o2 := o1.setBool `pp.funBinderTypes true
    let o3 := o2.setBool `pp.fieldNotation false
    o3.setBool `pp.beta true) (ppExpr e)
  return flattenOneLine fmt.pretty

private partial def hasFVarExpr (e : Expr) : Bool :=
  match e with
  | .fvar _ => true
  | .app f a => hasFVarExpr f || hasFVarExpr a
  | .forallE _ d b _ | .lam _ d b _ => hasFVarExpr d || hasFVarExpr b
  | .letE _ t v b _ => hasFVarExpr t || hasFVarExpr v || hasFVarExpr b
  | .mdata _ b | .proj _ _ b => hasFVarExpr b
  | _ => false

private def isAsciiAlphaChar (c : Char) : Bool :=
  (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')

private def isPlainIdentChar (c : Char) : Bool :=
  isAsciiAlphaChar c || (c >= '0' && c <= '9') || c == '_' || c == '\''

private def isTokenChar (c : Char) : Bool :=
  isPlainIdentChar c || c == '«' || c == '»'

private partial def replaceTokenBoundary (s token repl : String) : String :=
  if token.isEmpty then s
  else
    let cs := s.toList
    let tl := token.toList
    let rec go (xs : List Char) (prev : Option Char) : List Char :=
      match xs with
      | [] => []
      | x :: restAll =>
        let leftOk := match prev with | some c => !(isTokenChar c) | none => true
        if leftOk && tl.isPrefixOf xs then
          let rest := xs.drop tl.length
          let rightOk := match rest with | c :: _ => !(isTokenChar c) | [] => true
          if rightOk then (repl.toList ++ go rest (some (tl.getLastD ' '))) else (x :: go restAll (some x))
        else x :: go restAll (some x)
    String.ofList (go cs none)

private def replaceAllStr (s needle repl : String) : String :=
  String.intercalate repl (s.splitOn needle)

private def phMark (j : Nat) : String := "__bridgeFldVar" ++ toString j ++ "End"

private def replaceMarks (s : String) : String :=
  (List.range 300).foldl (fun acc j => replaceAllStr acc (phMark j) ("(v" ++ toString j ++ ")")) s

private def topMark (j : Nat) : String := "__bridgeTopVar" ++ toString j ++ "End"

private def replaceTopMarks (s : String) (topArgs : List String) : String :=
  (List.range 128).foldl (fun acc j =>
    match topArgs[j]? with
    | some a => replaceAllStr acc (topMark j) ("(" ++ a ++ ")")
    | none => acc) s

private partial def treeHasPropD (t : TDesc) : Bool :=
  match t with
  | .propD _ => true
  | .optD i | .listD i => treeHasPropD i
  | .prodD a b | .sumD a b => treeHasPropD a || treeHasPropD b
  | .funOutD ps ret => treeHasPropD ret || ps.any treeHasPropD
  | .structD _ _ _ fs _ => fs.any (fun p => treeHasPropD p.2)
  | .adtD _ _ cs _ => cs.any (fun c => match c with | (_, _, fs) => fs.any (fun f => treeHasPropD f.2))
  | _ => false

private partial def treeHasOutFnOrProp (t : TDesc) : Bool :=
  match t with
  | .funOutD _ _ | .propD _ => true
  | .optD i | .listD i => treeHasOutFnOrProp i
  | .prodD a b | .sumD a b => treeHasOutFnOrProp a || treeHasOutFnOrProp b
  | .structD _ _ _ fs _ => fs.any (fun p => treeHasOutFnOrProp p.2)
  | .adtD _ _ cs _ => cs.any (fun c => match c with | (_, _, fs) => fs.any (fun f => treeHasOutFnOrProp f.2))
  | _ => false

private def isProofFieldD (t : TDesc) : Bool :=
  match t with | .proofFieldD _ => true | _ => false

private def isOptParamConst (n : Name) : Bool := n.toString == "optParam" || n.toString == "Lean.optParam" || n.toString == "autoParam" || n.toString == "Lean.autoParam"

private partial def stripOptParamsExpr (e : Expr) : Expr :=
  Expr.replace (fun sub =>
    let args := sub.getAppArgs
    match sub.getAppFn with
    | .const cn _ =>
      if isOptParamConst cn && args.size == 2 then some args[0]! else none
    | _ => none) e

private partial def hasPrivateConst (e : Expr) : Bool :=
  match e with
  | .const cn _ => cn.toString.startsWith "_private"
  | .app f a => hasPrivateConst f || hasPrivateConst a
  | .forallE _ d b _ | .lam _ d b _ => hasPrivateConst d || hasPrivateConst b
  | .letE _ t v b _ => hasPrivateConst t || hasPrivateConst v || hasPrivateConst b
  | .mdata _ b | .proj _ _ b => hasPrivateConst b
  | _ => false

private partial def unfoldPrivateInExpr (fuel : Nat) (eIn : Expr) : MetaM Expr := do
  if fuel == 0 || !hasPrivateConst eIn then return eIn
  let env ← getEnv
  let e1 := Expr.replace (fun sub =>
    match sub with
    | .const cn lvs =>
      if cn.toString.startsWith "_private" then
        match env.find? cn with
        | some ci =>
          match ci.value? with
          | some val => some (val.instantiateLevelParams ci.levelParams lvs)
          | none => none
        | none => none
      else none
    | _ => none) eIn
  if e1 == eIn then return e1
  unfoldPrivateInExpr (fuel - 1) e1

private def ppSafeOneLine (eIn : Expr) : MetaM String := do
  let e ← unfoldPrivateInExpr 30 eIn
  ppFullOneLine e

private partial def substFvarsToMarkers (e : Expr) (fvs : List Expr) : Expr :=
  let fids := fvs.filterMap (fun f => match f with | .fvar fid => some fid | _ => none)
  Expr.replace (fun sub =>
    match sub with
    | .fvar fid =>
      let rec findIdx (l : List FVarId) (i : Nat) : Option Nat :=
        match l with
        | [] => none
        | x :: tl => if x == fid then some i else findIdx tl (i + 1)
      match findIdx fids 0 with
      | some j => some (Expr.lit (.strVal ("__bridgeFVarStrMark" ++ toString j ++ "End")))
      | none => none
    | _ => none) e

private def replaceMarkerLiterals (s : String) (repls : List String) : String :=
  (List.range repls.length).foldl (fun acc j =>
    replaceAllStr acc ("\"__bridgeFVarStrMark" ++ toString j ++ "End\"") (repls.getD j "")) s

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
  | .structD _ _ app _ _ => app
  | .enumD _ app _ => app
  | .adtD _ app _ _ => app
  | .finD n => "(Fin " ++ toString n ++ ")"
  | .sumD a b => "(Sum " ++ leanTypeStr a ++ " " ++ leanTypeStr b ++ ")"
  | .subD _ _ fullTypeStr _ => "(" ++ fullTypeStr ++ ")"
  | .funTableD dom _ ret => "(" ++ leanTypeStr dom ++ " → " ++ leanTypeStr ret ++ ")"
  | .propD _ => "Prop"
  | .packedDepD _ => "Unit"
  | .funExprD doms ret =>
    let parts := (doms.map leanTypeStr) ++ [leanTypeStr ret]
    "(" ++ String.intercalate " → " parts ++ ")"
  | _ => "Unit"

private def typeKey (t : TDesc) : String :=
  match t with
  | .structD _ _ app _ _ => "struct:" ++ app
  | .enumD _ app _ => "enum:" ++ app
  | .adtD _ app _ _ => "adt:" ++ app
  | .subD _ _ fullTypeStr _ => "sub:" ++ fullTypeStr
  | .funTableD dom _ ret => "ft:" ++ leanTypeStr dom ++ "->" ++ leanTypeStr ret
  | .funExprD _ _ => "fe:" ++ leanTypeStr t
  | _ => ""

private partial def collectTypes (t : TDesc) (acc : List (String × TDesc)) : List (String × TDesc) :=
  let afterChildren :=
    match t with
    | .optD inner | .listD inner => collectTypes inner acc
    | .prodD a b | .sumD a b => collectTypes b (collectTypes a acc)
    | .structD _ _ _ fs _ => fs.foldl (fun a p => collectTypes p.2 a) acc
    | .adtD _ _ cases _ => cases.foldl (fun a c => match c with | (_, _, fs) => fs.foldl (fun a2 f => collectTypes f.2 a2) a) acc
    | .subD base _ _ _ | .subDepD base _ _ => collectTypes base acc
    | .funTableD dom _ ret => collectTypes ret (collectTypes dom acc)
    | .funExprD doms ret => collectTypes ret (doms.foldl (fun a d => collectTypes d a) acc)
    | .funOutD ps ret => collectTypes ret (ps.foldl (fun a p => collectTypes p a) acc)
    | .packedDepD cs => cs.foldl (fun a c => match c with | (_, _, fs) => fs.foldl (fun a2 f => collectTypes f.2 a2) a) acc
    | _ => acc
  let key := typeKey t
  if key == "" || treeHasOutFnOrProp t then afterChildren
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
  | .propD _ => "RuleSandbox.Bridge.parsePropVal"
  | .tri => "RuleSandbox.Bridge.parseTri"
  | .stringD => "RuleSandbox.Bridge.parseString"
  | .optD inner => "(RuleSandbox.Bridge.parseOpt " ++ genParseFnRef inner table ++ ")"
  | .listD inner => "(RuleSandbox.Bridge.parseList " ++ genParseFnRef inner table ++ ")"
  | .prodD a b => "(RuleSandbox.Bridge.parseProd " ++ genParseFnRef a table ++ " " ++ genParseFnRef b table ++ ")"
  | .sumD a b => "(RuleSandbox.Bridge.parseSum " ++ genParseFnRef a table ++ " " ++ genParseFnRef b table ++ ")"
  | .finD n => "(RuleSandbox.Bridge.parseFin " ++ toString n ++ ")"
  | .structD _ _ _ _ _ => "(parseStruct_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .enumD _ _ _ => "(parseEnum_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .adtD _ _ _ _ => "(parseAdt_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .subD _ _ _ _ => "(parseSub_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funTableD _ _ _ => "(parseFunTable_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .funExprD _ _ => "(parseFunExpr_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | _ => "(fun _ => .error \"内部错误：非独立参数类型\")"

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
  | .finD _ | .finDepD _ => "RuleSandbox.Bridge.serFin"
  | .structD _ _ _ _ _ => "(serStruct_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .enumD _ _ _ => "(serEnum_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .adtD _ _ _ _ => "(serAdt_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .subD _ _ _ _ => "(serSub_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | .subDepD base _ _ => "(fun sv => (" ++ genSerFnRef base table ++ ") (sv.val))"
  | .funTableD _ _ _ => "(serFunTable_" ++ toString (typeIdxIn (typeKey t) table) ++ ")"
  | _ => "(fun _ => RuleSandbox.BJson.Val.null)"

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
  | .structD _ _ _ fs _ => fs.foldl (fun a p => a ++ outExtraParams p.2) []
  | .adtD _ _ cs _ => cs.foldl (fun a c => match c with | (_, _, fs) => a ++ (fs.foldl (fun a2 f => a2 ++ outExtraParams f.2) [])) []
  | _ => []

private def serFieldExprFor (d : TDesc) (valExpr : String) (table : List (String × TDesc)) : String :=
  match d with
  | .subDepD base _ _ => "(" ++ genSerFnRef base table ++ ") ((" ++ valExpr ++ ").val)"
  | _ => "(" ++ genSerFnRef d table ++ " " ++ valExpr ++ ")"

private partial def buildFlatJsonVal (t : TDesc) (valStr : String) (paramVars : List String) (depth : Nat) (table : List (String × TDesc)) (topArgs : List String) : String :=
  if !treeHasOutFnOrProp t then
    "(" ++ genSerFnRef t table ++ " (" ++ valStr ++ "))"
  else
    match t with
    | .funOutD args ret =>
      let used := paramVars.take args.length
      let rest := paramVars.drop args.length
      let app := "(" ++ valStr ++ (if used.isEmpty then "" else " " ++ String.intercalate " " used) ++ ")"
      buildFlatJsonVal ret app rest (depth + 1) table topArgs
    | .propD tmpl =>
      "(RuleSandbox.Bridge.serTri (" ++ replaceTopMarks tmpl topArgs ++ "))"
    | .prodD a b =>
      let ka := (outExtraParams a).length
      let pa := paramVars.take ka
      let pb := paramVars.drop ka
      "RuleSandbox.BJson.Val.arr #[" ++ buildFlatJsonVal a ("(" ++ valStr ++ ").1") pa depth table topArgs ++ ", " ++ buildFlatJsonVal b ("(" ++ valStr ++ ").2") pb depth table topArgs ++ "]"
    | .optD inner =>
      let pv := paramVars.take (outExtraParams inner).length
      let fn := "elm" ++ toString depth
      "(RuleSandbox.Bridge.serOpt (fun " ++ fn ++ " => " ++ buildFlatJsonVal inner fn pv (depth + 1) table topArgs ++ ") " ++ valStr ++ ")"
    | .listD inner =>
      let pv := paramVars.take (outExtraParams inner).length
      let fn := "elm" ++ toString depth
      "(RuleSandbox.Bridge.serList (fun " ++ fn ++ " => " ++ buildFlatJsonVal inner fn pv (depth + 1) table topArgs ++ ") " ++ valStr ++ ")"
    | .structD stName _ _ fs _ =>
      let rec buildFields (restFs : List (Name × TDesc)) (pv : List String) (acc : List String) : List String :=
        match restFs with
        | [] => acc
        | (fname, fd) :: tl =>
          if isProofFieldD fd then buildFields tl pv acc
          else
            let feLen := (outExtraParams fd).length
            let fPv := pv.take feLen
            let restPv := pv.drop feLen
            let accessor := escapeNameForSource (stName ++ fname)
            let valExpr := "(" ++ accessor ++ " (" ++ valStr ++ "))"
            let entry := "(\"" ++ fname.toString ++ "\", " ++ buildFlatJsonVal fd valExpr fPv depth table topArgs ++ ")"
            buildFields tl restPv (acc ++ [entry])
      let entries := buildFields fs paramVars []
      "RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " entries ++ "]"
    | .adtD _ _ cases _ =>
      let rec buildCases (restCs : List (String × String × List (String × TDesc))) (pv : List String) (acc : List String) : List String :=
        match restCs with
        | [] => acc
        | (tag, ctorFull, fs) :: tl =>
          let brExtraTotal := (fs.foldl (fun a f => a ++ outExtraParams f.2) []).length
          let brPv := pv.take brExtraTotal
          let restPv := pv.drop brExtraTotal
          let varNames := (List.range fs.length).map (fun i => "cv" ++ toString depth ++ "_" ++ toString i)
          let pat := if fs.isEmpty then ctorFull else "(" ++ ctorFull ++ " " ++ String.intercalate " " varNames ++ ")"
          let rec buildBrFields (rfs : List (String × TDesc)) (vns : List String) (pvl : List String) (accs : List String) : List String :=
            match rfs, vns with
            | [], _ => accs
            | f :: tlf, vn :: tln =>
              if isProofFieldD f.2 then buildBrFields tlf tln pvl accs
              else
                let feLen := (outExtraParams f.2).length
                let fPv := pvl.take feLen
                let restPvl := pvl.drop feLen
                let entry := "(\"" ++ f.1 ++ "\", " ++ buildFlatJsonVal f.2 vn fPv depth table topArgs ++ ")"
                buildBrFields tlf tln restPvl (accs ++ [entry])
            | _, [] => accs
          let fieldEntries := buildBrFields fs varNames brPv []
          let brExpr := "| " ++ pat ++ " => RuleSandbox.BJson.Val.obj [(\"tag\", RuleSandbox.BJson.Val.str \"" ++ tag ++ "\"), (\"fields\", RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " fieldEntries ++ "])]"
          buildCases tl restPv (acc ++ [brExpr])
      "match (" ++ valStr ++ ") with " ++ String.intercalate " " (buildCases cases paramVars [])
    | _ => "(" ++ genSerFnRef t table ++ " (" ++ valStr ++ "))"

-- Accessors are generated from the exact constructor field list. A field missing
-- from that list cannot become a default value when the model calls the function.
private partial def dslInputExpr (d ret : TDesc) (table : List (String × TDesc)) (value : String) : String :=
  let get := "(fun input => " ++ value ++ ")"
  let direct :=
    if leanTypeStr d == leanTypeStr ret then "(some " ++ get ++ ")"
    else match ret with
      | .optD inner => if leanTypeStr inner == leanTypeStr d then "(some (fun input => some " ++ value ++ "))" else "none"
      | _ => "none"
  let source := fun (fields : List String) =>
    "(.source (fun input => " ++ serFieldExprFor d value table ++ ") [" ++ String.intercalate ", " fields ++ "] " ++ direct ++ ")"
  match d with
  | .nat => "(.natural " ++ get ++ ")"
  | .int => "(.integer " ++ get ++ ")"
  | .bool => "(.flag " ++ get ++ ")"
  | .tri => "(.status ⟨" ++ get ++ ", true⟩)"
  | .structD stName _ _ fs _ =>
    let children := (fs.filter (fun p => !isProofFieldD p.2)).map fun p =>
      let v := "(" ++ escapeNameForSource (stName ++ p.1) ++ " " ++ value ++ ")"
      "(" ++ (Json.str p.1.toString).compress ++ ", " ++ dslInputExpr p.2 ret table v ++ ")"
    source children
  | _ => source []

private def dslTargetExpr (ret : TDesc) (table : List (String × TDesc)) : String :=
  let label := match ret with
    | .enumD _ ty cases => ty ++ "（" ++ String.intercalate "、" (cases.map Prod.fst) ++ "）"
    | _ => leanTypeStr ret
  let parse := match ret with
    | .propD _ => "RuleSandbox.Bridge.parseDslProp"
    | _ => genParseFnRef ret table
  let conversions := match ret with
    | .nat => ", natural := some id"
    | .int => ", integer := some id"
    | .bool => ", flag := some id"
    | .tri => ", status := some id"
    | .optD .nat => ", natural := some some"
    | .optD .int => ", integer := some some"
    | .optD .bool => ", flag := some some"
    | .optD .tri => ", status := some some"
    | .propD _ => ", flag := some (fun b => if b then True else False), proposition := true"
    | _ => ""
  "{ label := " ++ (Json.str (flattenOneLine label)).compress ++ ", parse := " ++ parse ++ conversions ++ " }"

private def dslParserDef (idx : Nat) (doms : List TDesc) (ret : TDesc) (table : List (String × TDesc)) : String :=
  let binders := doms.mapIdx (fun k d => "(x" ++ toString k ++ " : " ++ leanTypeStr d ++ ")")
  let tupleTy := "(" ++ String.intercalate " × " (doms.map leanTypeStr) ++ ")"
  let tuple := "(" ++ String.intercalate ", " (doms.mapIdx (fun k _ => "x" ++ toString k)) ++ ")"
  let inputs := doms.mapIdx fun k d =>
    let accessor := "input" ++ String.join (List.replicate k ".2") ++ (if k + 1 < doms.length then ".1" else "")
    dslInputExpr d ret table ("(" ++ accessor ++ ")")
  String.intercalate "\n" [
    "private def parseFunExpr_" ++ toString idx ++ " (dslJ : RuleSandbox.BJson.Val) : Except String " ++ leanTypeStr (.funExprD doms ret) ++ " := do",
    "  let inputs : Array (RuleSandbox.Bridge.DslTerm " ++ tupleTy ++ " " ++ leanTypeStr ret ++ ") := #[" ++ String.intercalate ", " inputs ++ "]",
    "  let compiled ← RuleSandbox.Bridge.compileDsl dslJ inputs " ++ dslTargetExpr ret table,
    "  pure (fun " ++ String.intercalate " " binders ++ " => compiled " ++ tuple ++ ")", ""]

private partial def hasDsl : TDesc → Bool
  | .funExprD .. => true
  | .optD a | .listD a | .subD a .. | .subDepD a .. => hasDsl a
  | .prodD a b | .sumD a b => hasDsl a || hasDsl b
  | .structD _ _ _ fs _ => fs.any (fun p => hasDsl p.2)
  | .adtD _ _ cs _ => cs.any (fun c => c.2.2.any (fun f => hasDsl f.2))
  | .funTableD _ _ ret => hasDsl ret
  | _ => false

private def dslAt (t : TDesc) (piece parse : String) : String :=
  if hasDsl t then "RuleSandbox.Bridge.withDslPath " ++ (Json.str piece).compress ++ " (" ++ parse ++ ")"
  else parse

private partial def fieldParseLines (pos : Nat) (fieldKey : String) (containerVar : String) (d : TDesc) (table : List (String × TDesc)) : List String :=
  let vName := "v" ++ toString pos
  match d with
  | .proofFieldD propTmpl =>
    ["  let pv" ++ toString pos ++ " ← (" ++ replaceMarks propTmpl ++ ")",
     "  let " ++ vName ++ " := (PLift.down pv" ++ toString pos ++ ")"]
  | .finDepD nTmpl =>
    let nE := replaceMarks nTmpl
    ["  let j" ++ toString pos ++ " ← RuleSandbox.Bridge.objField " ++ containerVar ++ " \"" ++ fieldKey ++ "\"",
     "  let " ++ vName ++ " ← (" ++ "(RuleSandbox.Bridge.parseNat (j" ++ toString pos ++ ")).bind (fun rawN => ((if h : rawN < (" ++ nE ++ ") then .ok (⟨rawN, h⟩ : Fin (" ++ nE ++ ")) else .error \"Fin 参数超出动态上界\") : Except String (Fin (" ++ nE ++ ")))))" ++ ")"]
  | .subDepD base predTmpl fullTmpl =>
    let predE := replaceMarks predTmpl
    let fullE := replaceMarks fullTmpl
    ["  let j" ++ toString pos ++ " ← RuleSandbox.Bridge.objField " ++ containerVar ++ " \"" ++ fieldKey ++ "\"",
     "  let " ++ vName ++ " ← (" ++ "(" ++ genParseFnRef base table ++ " (j" ++ toString pos ++ ")).bind (fun rawV => ((if h : (" ++ predE ++ ") rawV then .ok (⟨rawV, h⟩ : " ++ fullE ++ ") else .error \"Subtype 谓词约束不满足\") : Except String " ++ fullE ++ ")))" ++ ")"]
  | _ =>
    ["  let j" ++ toString pos ++ " ← RuleSandbox.Bridge.objField " ++ containerVar ++ " \"" ++ fieldKey ++ "\"",
     "  let " ++ vName ++ " ← " ++ dslAt d ((if containerVar == "fj" then ".fields." else ".") ++ fieldKey) (genParseFnRef d table ++ " (j" ++ toString pos ++ ")")]

private def genOneTableDef (idx : Nat) (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .structD stName ctor _ fs _ =>
    let tyStr := leanTypeStr t
    let pLines : List String :=
      ["private def parseStruct_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
      (List.range fs.length).flatMap (fun i =>
        let p := fs.getD i (Name.mkStr1 "x", .nat)
        fieldParseLines i p.1.toString "j" p.2 table)
    let varNames := String.intercalate " " ((List.range fs.length).map (fun i => "v" ++ toString i))
    let visFs := fs.filter (fun p => !isProofFieldD p.2)
    let serFields := visFs.map (fun p =>
      let accessor := escapeNameForSource (stName ++ p.1)
      "(\"" ++ p.1.toString ++ "\", " ++ serFieldExprFor p.2 ("(" ++ accessor ++ " (v))") table ++ ")")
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
  | .adtD _ _ cases _ =>
    let tyStr := leanTypeStr t
    let branchDefs := cases.mapIdx (fun k c =>
      match c with
      | (_tag, ctorFull, fs) =>
        let nonProofCount := (fs.filter (fun f => !isProofFieldD f.2)).length
        let pLines : List String :=
          ["private def parseAdt_" ++ toString idx ++ "_br_" ++ toString k ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
          (if nonProofCount == 0 then [] else ["  let fj ← RuleSandbox.Bridge.objField j \"fields\""]) ++
          (List.range fs.length).flatMap (fun i =>
            let f := fs.getD i ("f", .nat)
            fieldParseLines i f.1 "fj" f.2 table)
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
        let valsForFields := (List.range fs.length).filterMap (fun i =>
          let f := fs.getD i ("", .nat)
          if isProofFieldD f.2 then none else some ("(\"" ++ f.1 ++ "\", " ++ serFieldExprFor f.2 ("(" ++ vars.getD i "x0" ++ ")") table ++ ")"))
        "| " ++ pat ++ " => RuleSandbox.BJson.Val.obj [(\"tag\", RuleSandbox.BJson.Val.str \"" ++ tag ++ "\"), (\"fields\", RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " valsForFields ++ "])]")
    let serDef := "private def serAdt_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  match v with " ++ String.intercalate " " serBranches ++ "\n"
    String.intercalate "\n" branchDefs ++ parseMain ++ serDef
  | .subD base predStr _ _ =>
    let tyStr := leanTypeStr t
    let parseDef := "private def parseSub_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " :=\n  match " ++ genParseFnRef base table ++ " j with\n  | .ok v => ((if h : (" ++ predStr ++ ") v then .ok (⟨v, h⟩) else .error \"Subtype 参数不满足谓词约束\") : Except String " ++ tyStr ++ ")\n  | .error e => .error e\n"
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
  | .funExprD doms ret => dslParserDef idx doms ret table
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

private def buildProofExceptTmpl (ftSub : Expr) (fvExprs : List Expr) (k : Nat) : MetaM (Except String String) := do
  try
    let dTy ← mkAppM ``Decidable #[ftSub]
    let instOpt ← withTransparency .all (synthInstance? dTy)
    let some inst := instOpt | return .error "证明字段命题在提取期未能合成 Decidable 实例"
    let instClean ← instantiateMVars inst
    if instClean.hasMVar || instClean.hasLevelMVar then return .error "证明字段实例含未解析元变量"
    let callE := mkAppN (Expr.const `RuleSandbox.Bridge.checkPropWith []) #[ftSub, instClean, Expr.lit (.strVal "字段/参数自动证明约束不满足")]
    let subE := substFvarsToMarkers callE (fvExprs.take k)
    let rawS ← ppSafeOneLine subE
    return .ok (replaceMarkerLiterals rawS ((List.range k).map phMark))
  catch ex =>
    let m ← ex.toMessageData.toString
    return .error ("证明字段模板生成异常: " ++ m.take 120)

private partial def fieldTypeDesc (fuel : Nat) (ftSubIn : Expr) (fvExprs : List Expr) (k : Nat) (recFn : Nat → Expr → MetaM (Except String TDesc)) : MetaM (Except String TDesc) := do
  let ftSub := stripOptParamsExpr ftSubIn
  let markifyE (e : Expr) : MetaM String := do
    let subE := substFvarsToMarkers e (fvExprs.take k)
    let rawS ← ppSafeOneLine subE
    return replaceMarkerLiterals rawS ((List.range k).map phMark)
  if ← isProp ftSub then
    match ← buildProofExceptTmpl ftSub fvExprs k with
    | .ok tmpl => return .ok (.proofFieldD tmpl)
    | .error e => return .error e
  let w ← whnf ftSub
  match w.getAppFn with
  | .const n _ =>
    let args := w.getAppArgs
    if n == ``Fin && args.size == 1 then
      let nTmpl ← markifyE args[0]!
      if strHasSubstr nTmpl "__bridgeFldVar" then return .ok (.finDepD nTmpl)
      return ← recFn fuel ftSub
    if n == ``Subtype && args.size == 2 then
      let predTmpl ← markifyE args[1]!
      let baseS ← ppSafeOneLine args[0]!
      let fullTmpl := "(@Subtype " ++ baseS ++ " " ++ predTmpl ++ ")"
      if strHasSubstr fullTmpl "__bridgeFldVar" then
        let b0Marked ← markifyE args[0]!
        if strHasSubstr b0Marked "__bridgeFldVar" then
          return .error "Subtype 基类型依赖前字段变量（暂不支持）"
        let bDesc ← recFn fuel args[0]!
        return match bDesc with
          | .ok bd => .ok (.subDepD bd predTmpl fullTmpl)
          | .error e => .error e
      return ← recFn fuel ftSub
    return ← recFn fuel ftSub
  | _ => return ← recFn fuel ftSub

private def collectDefaultPi (fuel : Nat) (ty : Expr) : MetaM (List Expr × Expr) := do
  let rec go (f : Nat) (cur : Expr) (acc : List Expr) : MetaM (List Expr × Expr) := do
    match f with
    | 0 => return (acc, cur)
    | f' + 1 =>
      let curW ← whnf cur
      match curW with
      | .forallE _ dIn bIn bi =>
        let b := stripOptParamsExpr bIn
        let d := stripOptParamsExpr dIn
        if b.hasLooseBVars then return (acc, cur)
        let (ds, out) ← go f' b acc
        if bi == BinderInfo.default then return (d :: ds, out) else return (ds, out)
      | _ => return (acc, cur)
  go fuel ty []

private partial def uniqueKeyStr (used : List String) (s : String) (k : Nat) : String :=
  if used.contains s then uniqueKeyStr used (s ++ "_" ++ toString k) (k + 1) else s

private def makeUniqueKeys (fs : List (Name × TDesc)) : List (String × TDesc) :=
  let rec go (xs : List (Name × TDesc)) (idx : Nat) (used : List String) (acc : List (String × TDesc)) : List (String × TDesc) :=
    match xs with
    | [] => acc
    | (n, d) :: tl =>
      let raw := n.toString
      let cand0 := if raw == "" || raw == "_" || used.contains raw then "arg" ++ toString idx else raw
      let key := uniqueKeyStr used cand0 0
      go tl (idx + 1) (key :: used) (acc ++ [(key, d)])
  go fs 0 [] []

private def evalDecideBool (applied : Expr) : MetaM Bool := do
  try
    let dTy ← mkAppM ``Decidable #[applied]
    let instOpt ← withTransparency .all (synthInstance? dTy)
    match instOpt with
    | some inst =>
      let full := mkAppN (Expr.const ``decide []) #[applied, inst]
      let w ← withTransparency .all (whnf full)
      return w == Expr.const ``Bool.true []
    | none => return false
  catch _ => return false

private def candidatesForField (td : TDesc) (ftSub : Expr) : MetaM (List (Expr × Json)) := do
  match td with
  | .nat =>
    return [1, 2, 3, 5, 10, 4, 6, 7, 8, 12, 15, 20, 30, 60, 100, 0].map (fun n => (Expr.lit (.natVal n), Json.num (Int.ofNat n)))
  | .int =>
    let nums : List Int := [-1, 1, -2, 2, 3, -3, 5, 10, 0, 20]
    let mut out : List (Expr × Json) := []
    for n in nums do
      let e ← if n >= 0 then mkAppM ``Int.ofNat #[Expr.lit (.natVal n.toNat)] else mkAppM ``Int.negOfNat #[Expr.lit (.natVal (-n).toNat)]
      out := out ++ [(e, Json.num n)]
    return out
  | .bool =>
    return [(Expr.const ``Bool.true [], Json.bool true), (Expr.const ``Bool.false [], Json.bool false)]
  | .tri =>
    return [
      (Expr.const `CnLaw.Organization.FactStatus.established [], Json.str "established"),
      (Expr.const `CnLaw.Organization.FactStatus.negated [], Json.str "negated"),
      (Expr.const `CnLaw.Organization.FactStatus.undetermined [], Json.str "undetermined")
    ]
  | .stringD =>
    return ["1", "12", "123", "10", "0", "01", "甲", "a"].map (fun s => (Expr.lit (.strVal s), Json.str s))
  | .enumD _ _ cs =>
    let w ← whnf ftSub
    let env ← getEnv
    match w.getAppFn with
    | .const tn _ =>
      match env.find? tn with
      | some (.inductInfo ind) =>
        return (cs.zip ind.ctors).map (fun pr => match pr with | (c, ctorN) => (Expr.const ctorN [], Json.str c.1))
      | _ => return []
    | _ => return []
  | .optD inner =>
    let w ← whnf ftSub
    let innerTy := w.getAppArgs.getD 0 (Expr.const ``Nat [])
    let mut out : List (Expr × Json) := []
    let noneE? ← try pure (some (← mkAppOptM ``Option.none #[some innerTy])) catch _ => pure none
    match noneE? with
    | some ne => if !ne.hasLevelMVar then out := out ++ [(ne, Json.null)]
    | none => pure ()
    let inCands ← candidatesForField inner innerTy
    for (ie, ij) in inCands.take 6 do
      let se? ← try pure (some (← mkAppOptM ``Option.some #[some innerTy, some ie])) catch _ => pure none
      match se? with
      | some se => if !se.hasLevelMVar then out := out ++ [(se, ij)]
      | none => pure ()
    return out
  | .listD inner =>
    let w ← whnf ftSub
    let innerTy := w.getAppArgs.getD 0 (Expr.const ``Nat [])
    let nilE? ← try pure (some (← mkAppOptM ``List.nil #[some innerTy])) catch _ => pure none
    let mut out : List (Expr × Json) := []
    match nilE? with
    | some nilE =>
      if !nilE.hasLevelMVar then
        out := out ++ [(nilE, Json.arr #[])]
        let inCands ← candidatesForField inner innerTy
        for (ie, ij) in inCands.take 5 do
          let consE? ← try pure (some (← mkAppOptM ``List.cons #[some innerTy, some ie, some nilE])) catch _ => pure none
          match consE? with
          | some ce => if !ce.hasLevelMVar then out := out ++ [(ce, Json.arr #[ij])]
          | none => pure ()
    | none => pure ()
    return out
  | _ => return []

private partial def findValidSampleObjs (fieldFvs : List Expr) (fieldTypes : List Expr) (out : List (Name × TDesc)) (target : Nat) : MetaM (List (List (Nat × Json))) := do
  if !out.any (fun p => isProofFieldD p.2) then return []
  let mut candArr : Array (List (Expr × Json)) := #[]
  for (p, tyE) in out.zip fieldTypes do
    if isProofFieldD p.2 then candArr := candArr.push []
    else candArr := candArr.push (← candidatesForField p.2 tyE)
  let rec dfs (idx : Nat) (chosen : List Expr) (acc : List (Nat × Json)) (results : List (List (Nat × Json))) : MetaM (List (List (Nat × Json))) := do
    if results.length >= target then return results
    if idx == fieldFvs.length then return results ++ [acc]
    let tdHere := (out.getD idx (Name.mkStr1 "x", TDesc.nat)).2
    if isProofFieldD tdHere then
      let fids := (fieldFvs.take idx).filterMap (fun f => match f with | .fvar fid => some fid | _ => none)
      let subProp := Expr.replace (fun sub =>
        match sub with
        | .fvar fid =>
          let rec findI (l : List FVarId) (i : Nat) : Option Nat :=
            match l with
            | [] => none
            | x :: tl => if x == fid then some i else findI tl (i + 1)
          match findI fids 0 with
          | some j => some (chosen.getD j (Expr.lit (.natVal 0)))
          | none => none
        | _ => none) (fieldTypes.getD idx (Expr.const ``True []))
      let ok ← try evalDecideBool subProp catch _ => pure false
      if ok then
        dfs (idx + 1) (chosen ++ [fieldFvs.getD idx (Expr.const ``Nat [])]) acc results
      else pure results
    else
      let cs := candArr.getD idx []
      let mut curRes := results
      for (cE, cJ) in cs do
        if curRes.length < target then
          let r ← dfs (idx + 1) (chosen ++ [cE]) (acc ++ [(idx, cJ)]) curRes
          curRes := r
      return curRes
  dfs 0 [] [] []

private def samplePairsToObjStr (keys : List String) (pairs : List (Nat × Json)) : String :=
  let kvs : List (String × Json) := pairs.filterMap (fun pr =>
    match pr with
    | (idx, jv) =>
      match keys[idx]? with
      | some k => some (k, jv)
      | none => none)
  Lean.Json.compress (Lean.Json.mkObj kvs)

private def describeCtorFields (isOut : Bool) (fuel numParams : Nat) (tyArgs : Array Expr) (ctorName : Name) (recFn : Nat → Expr → MetaM (Except String TDesc)) : MetaM (Except String (List (Name × TDesc) × List (List (Nat × Json)))) := do
  let env ← getEnv
  let some ci := env.find? ctorName | return .error ("找不到构造器: " ++ ctorName.toString)
  forallTelescope ci.type fun xs _body => do
    if xs.size < numParams then return .error "构造器 binder 数少于类型参数数"
    let paramFvs := (xs.toList.take numParams).toArray
    let fieldFvs := xs.toList.drop numParams
    let mut out : List (Name × TDesc) := []
    let mut fieldTypes : List Expr := []
    for k in List.range fieldFvs.length do
      let fv := fieldFvs.getD k (.const ``Nat [])
      let ft ← inferType fv
      let substMap := (List.range numParams).map (fun j =>
        (paramFvs.getD j (.const ``Nat []), tyArgs[j]?.getD (.const ``Nat [])))
      let ftSub := Expr.replace (fun sub => substMap.find? (fun m => m.1 == sub) |>.map (fun m => m.2)) ft
      let ld ← getFVarLocalDecl fv
      let fname := ld.userName
      let sub ← fieldTypeDesc fuel ftSub fieldFvs k recFn
      match sub with
      | .error e => return .error ("字段 " ++ fname.toString ++ ": " ++ e)
      | .ok td =>
        out := out ++ [(fname, td)]
        fieldTypes := fieldTypes ++ [ftSub]
    let samples ← if isOut then pure [] else findValidSampleObjs fieldFvs fieldTypes out 24
    return .ok (out, samples)

private def filterEnumAllowedTags (predExpr : Expr) (baseTy : Expr) (allTags : List String) : MetaM (List String) := do
  let env ← getEnv
  let baseW ← whnf baseTy
  match baseW.getAppFn with
  | .const bn _ =>
    match env.find? bn with
    | some (.inductInfo ind) =>
      if ind.ctors.length != allTags.length then return allTags
      let mut allowed : List String := []
      for (tag, c) in allTags.zip ind.ctors do
        let ok ← try
          let applied := Expr.app predExpr (Expr.const c [])
          evalDecideBool applied
        catch _ => pure false
        if ok then allowed := allowed ++ [tag]
      return allowed
    | _ => return allTags
  | _ => return allTags

private def filterNumericAllowedTags (predExpr : Expr) (isNatBase : Bool) : MetaM (List String) := do
  let natCandidates : List Nat := [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 16, 20, 24, 25, 28, 30, 31, 60, 90, 100, 180, 365, 1000, 5000, 10000]
  let negCandidates : List Nat := [1, 2, 5, 10, 100]
  let mut allowed : List String := []
  if !isNatBase then
    for n in negCandidates do
      let ok ← try
        let valExpr ← mkAppM ``Int.negOfNat #[Expr.lit (.natVal n)]
        evalDecideBool (Expr.app predExpr valExpr)
      catch _ => pure false
      if ok then allowed := allowed ++ [toString (- (Int.ofNat n))]
  for n in natCandidates do
    let ok ← try
      let valExpr : Expr ← if isNatBase then pure (Expr.lit (.natVal n)) else mkAppM ``Int.ofNat #[Expr.lit (.natVal n)]
      evalDecideBool (Expr.app predExpr valExpr)
    catch _ => pure false
    if ok then allowed := allowed ++ [toString n]
  return allowed

private partial def describeTypeCore (isOut : Bool) (fuel : Nat) (ty0In : Expr) : MetaM (Except String TDesc) := do
  let ty0 := stripOptParamsExpr ty0In
  if ty0.hasLooseBVars then return .error "类型含松散变量"
  match fuel with
  | 0 => return .error "类型嵌套过深（可能为递归类型）"
  | fuel + 1 =>
    let ty ← whnf ty0
    if ty.hasLooseBVars then return .error "类型化简后含松散变量"
    match ty with
    | .sort lvl => if lvl == Level.zero then return .ok (.propD "")
    | _ => pure ()
    if isOut then
      if ← isProp ty then return .ok (.propD "")
      match ty with
      | .forallE _ _ _ _ =>
        let (ds, baseRet) ← collectDefaultPi 24 ty
        if ds.isEmpty then return .error "返回值函数无显式参数可外提"
        let mut paramDescs : List TDesc := []
        let mut failed : Option String := none
        for aty in ds do
          if failed.isNone then
            let sub ← describeTypeCore false fuel aty
            match sub with
            | .error e => failed := some e
            | .ok td => paramDescs := paramDescs ++ [td]
        match failed with
        | some e => return .error ("返回值外提参数类型: " ++ e)
        | none =>
          let retRes ← describeTypeCore true fuel baseRet
          return match retRes with
            | .ok rd => .ok (.funOutD paramDescs rd)
            | .error e => .error e
      | _ => pure ()
    match ty.getAppFn with
    | .const n _ =>
      let args := ty.getAppArgs
      if n == ``Nat then return .ok .nat
      if n == ``Int then return .ok .int
      if n == ``Bool then return .ok .bool
      if n == ``String then return .ok .stringD
      if n.toString == "CnLaw.Organization.FactStatus" then return .ok .tri
      if n == ``PUnit || n.toString == "PUnit" || n == ``Unit then
        return .ok (.enumD (Name.mkStr1 "Unit") "Unit" [("unit", "Unit.unit")])
      if n.toString == "optParam" || n.toString == "Lean.optParam" then
        if args.size == 2 then return ← describeTypeCore isOut fuel args[0]!
        else return .error "optParam 参数个数异常"
      if n == ``Option && args.size == 1 then
        let inner ← describeTypeCore isOut fuel args[0]!
        return match inner with | .ok d => .ok (.optD d) | .error e => .error e
      if n == ``List && args.size == 1 then
        let inner ← describeTypeCore isOut fuel args[0]!
        return match inner with | .ok d => .ok (.listD d) | .error e => .error e
      if n == ``Prod && args.size == 2 then
        let a ← describeTypeCore isOut fuel args[0]!
        let b ← describeTypeCore isOut fuel args[1]!
        return match a, b with
          | .ok da, .ok db => .ok (.prodD da db)
          | .error e, _ => .error e
          | _, .error e => .error e
      if n == ``Sum && args.size == 2 then
        let a ← describeTypeCore isOut fuel args[0]!
        let b ← describeTypeCore isOut fuel args[1]!
        return match a, b with
          | .ok da, .ok db => .ok (.sumD da db)
          | .error e, _ => .error e
          | _, .error e => .error e
      if n == ``Fin && args.size == 1 then
        let a0 ← whnf args[0]!
        match a0 with
        | .lit (.natVal k) =>
          if k == 0 then return .error "Fin 0 为空类型，无合法输入值"
          else return .ok (.finD k)
        | _ =>
          let nStr ← ppSafeOneLine args[0]!
          return .ok (.finDepD nStr)
      if n == ``Subtype && args.size == 2 then
        let base ← describeTypeCore isOut fuel args[0]!
        match base with
        | .error e => return .error e
        | .ok bd =>
          if hasFVarExpr args[1]! then return .error "Subtype 谓词含自由变量"
          let predStr ← ppSafeOneLine args[1]!
          let baseTypeStr ← ppSafeOneLine args[0]!
          let fullTypeStr := "(@Subtype " ++ baseTypeStr ++ " " ++ predStr ++ ")"
          let mut allowed : List String := []
          match bd with
          | .enumD _ _ cs =>
            if !isOut then allowed ← filterEnumAllowedTags args[1]! args[0]! (cs.map (fun c => c.1))
          | .int =>
            if !isOut then allowed ← filterNumericAllowedTags args[1]! false
          | .nat =>
            if !isOut then allowed ← filterNumericAllowedTags args[1]! true
          | _ => pure ()
          return .ok (.subD bd predStr fullTypeStr allowed)
      let env ← getEnv
      match getStructureInfo? env n with
      | some _info =>
        let some ci := env.find? n | return .error ("找不到类型定义: " ++ n.toString)
        let .inductInfo ind := ci | return .error ("不是归纳类型: " ++ n.toString)
        if ind.numIndices != 0 || args.size != ind.numParams then
          return .error ("结构体参数个数不匹配: " ++ n.toString)
        match ind.ctors with
        | [ctor] =>
          let fsRes ← describeCtorFields isOut fuel ind.numParams args ctor (describeTypeCore isOut)
          match fsRes with
          | .ok (fs, samples) =>
            let appStr ← typeAppStrOf n args
            let keys := fs.map (fun p => p.1.toString)
            let sampleStrs := samples.map (fun ps => samplePairsToObjStr keys ps)
            return .ok (.structD n ctor appStr fs sampleStrs)
          | .error e => return .error ("结构体 " ++ n.toString ++ ": " ++ e)
        | _ => return .error ("非单构造器结构: " ++ n.toString)
      | none =>
        match env.find? n with
        | some (.inductInfo ind) =>
          if ind.ctors.isEmpty then return .error ("空类型（0 构造器）不支持: " ++ n.toString)
          if ind.numIndices != 0 || args.size != ind.numParams then
            return .error ("带索引或类型参数个数不匹配的归纳类型: " ++ n.toString)
          let mut rows : List (String × String × List (String × TDesc)) := []
          let mut branchSamples : List (List String) := []
          let mut maxFields := 0
          let mut failed : Option String := none
          for c in ind.ctors do
            if failed.isNone then
              let fsRes ← describeCtorFields isOut fuel ind.numParams args c (describeTypeCore isOut)
              match fsRes with
              | .error e => failed := some e
              | .ok (fs, samples) =>
                let fieldsJson := makeUniqueKeys fs
                let tag := shortNameStr c
                let ctorFull := escapeNameForSource c
                let ks := fieldsJson.map (fun p => p.1)
                rows := rows ++ [(tag, ctorFull, fieldsJson)]
                branchSamples := branchSamples ++ [samples.map (fun ps => samplePairsToObjStr ks ps)]
                if fs.length > maxFields then maxFields := fs.length
          match failed with
          | some e => return .error ("类型 " ++ n.toString ++ " 构造器解析失败: " ++ e)
          | none =>
            let appStr ← typeAppStrOf n args
            if maxFields == 0 then
              let enumCases := rows.map (fun r => match r with | (tag, full, _) => (tag, full))
              return .ok (.enumD n appStr enumCases)
            else
              return .ok (.adtD n appStr rows branchSamples)
        | _ =>
          return .error ("非支持类型（非基础类型/非结构体/非归纳）: " ++ n.toString)
    | _ =>
      match ty with
      | .forallE _ _ _ _ =>
        let (ds, baseRet) ← collectDefaultPi 20 ty
        if ds.isEmpty then return .error "函数类型无显式参数"
        let mut domDescs : List TDesc := []
        let mut failed : Option String := none
        for d in ds do
          if failed.isNone then
            let sub ← describeTypeCore false fuel d
            match sub with
            | .error e => failed := some e
            | .ok td => domDescs := domDescs ++ [td]
        match failed with
        | some e => return .error ("函数定义域类型: " ++ e)
        | none =>
          if domDescs.length == 1 then
            match finiteDomainCases (domDescs.getD 0 .nat) with
            | some domCases =>
              let retRes ← describeTypeCore false fuel baseRet
              return match retRes with
                | .ok retD => .ok (.funTableD (domDescs.getD 0 .nat) domCases retD)
                | .error e => .error ("函数返回值类型: " ++ e)
            | none => pure ()
          let retRes ← describeTypeCore false fuel baseRet
          return match retRes with
            | .ok retD => .ok (.funExprD domDescs retD)
            | .error e => .error ("函数返回值类型: " ++ e)
      | _ => return .error "复杂类型表达式"

private partial def exprHasFVarId (fid : FVarId) (e : Expr) : Bool :=
  match e with
  | .fvar f => f == fid
  | .app f a => exprHasFVarId fid f || exprHasFVarId fid a
  | .forallE _ d b _ | .lam _ d b _ => exprHasFVarId fid d || exprHasFVarId fid b
  | .letE _ t v b _ => exprHasFVarId fid t || exprHasFVarId fid v || exprHasFVarId fid b
  | .mdata _ b | .proj _ _ b => exprHasFVarId fid b
  | _ => false

private def exprHasAnyFVarId (fids : List FVarId) (e : Expr) : Bool :=
  fids.any (fun fid => exprHasFVarId fid e)

private partial def elimMinorLayout (fn : Name) (origLevels : List Level) (act : List (Nat × Expr) → Expr → Nat → MetaM (Option Expr)) : MetaM (Option Expr) := do
  try
    if fn == ``Eq then return none
    let envE ← getEnv
    let some _ := envE.find? fn | return none
    let recTy0 ← inferType (Expr.const fn origLevels)
    let recTyW ← whnf recTy0
    let mut curTy := recTyW
    let mut totalArity := 0
    for _ in List.range 100 do
      match curTy with
      | .forallE _ _ b _ =>
        totalArity := totalArity + 1
        curTy := b
      | _ => break
    if totalArity < 3 then return none
    let rec openBinders (k : Nat) (ct : Expr) (acc : Array Expr) (domAcc : Array Expr) : MetaM (Option Expr) := do
      if k == 0 then
        let mt ← inferType acc[0]!
        let mw ← whnf mt
        match mw with
        | .forallE _ _ _ _ =>
          let mut minorDoms : List (Nat × Expr) := []
          for i in List.range (acc.size - 1) do
            let idx := i + 1
            let b := acc[idx]!
            let aTy ← inferType b
            let isM ← try
              forallTelescopeReducing aTy fun _ bodyM => do
                if bodyM.getAppFn == acc[0]! then pure true
                else
                  match bodyM with
                  | .sort l => pure (l == Level.zero)
                  | _ => pure false
            catch _ => pure false
            if isM then minorDoms := minorDoms ++ [(idx, domAcc.getD idx domAcc[0]!)]
          if minorDoms.isEmpty || minorDoms.length >= totalArity - 1 then
            return none
          let r ← act minorDoms acc[0]! totalArity
          match r with
          | some res =>
            let fids := acc.toList.filterMap (fun f => match f with | .fvar fid => some fid | _ => none)
            if exprHasAnyFVarId fids res then return none else return some res
          | none => return none
        | _ => return none
      else
        let cw ← whnf ct
        match cw with
        | .forallE _ dom body _ =>
          let u ← Lean.mkFreshUserName `elimB
          withLocalDecl u .default dom fun fv =>
            openBinders (k - 1) (body.instantiate1 fv) (acc.push fv) (domAcc.push dom)
        | _ => return none
    openBinders totalArity recTyW #[] #[]
  catch _ => return none

private partial def propToBoolExpr (depth : Nat) (pIn : Expr) : MetaM (Option Expr) := do
  if depth == 0 then return none
  let fuel := depth - 1
  let tryDecide (q : Expr) (allTrans : Bool) : MetaM (Option Expr) := do
    try
      let dTy ← mkAppM ``Decidable #[q]
      let inst? ← if allTrans then withTransparency .all (synthInstance? dTy) else synthInstance? dTy
      match inst? with
      | some inst =>
        let dExpr0 := mkAppN (Expr.const ``decide []) #[q, inst]
        let dExpr ← instantiateMVars dExpr0
        let dTyInf ← inferType dExpr
        if dTyInf.isConstOf ``Bool && !dExpr.hasMVar && !dExpr.hasLooseBVars then return some dExpr else return none
      | none => return none
    catch _ => return none
  let tryAllDecide : MetaM (Option Expr) := do
    match ← tryDecide pIn false with
    | some b => return some b
    | none =>
      match ← tryDecide pIn true with
      | some b => return some b
      | none => return none
  let mkBoolBin (n : Name) (x y : Expr) : MetaM (Option Expr) := do
    try
      let e ← mkAppM n #[x, y]
      return some e
    catch _ => return none
  let mkBoolCond (bC bT bE : Expr) : MetaM (Option Expr) := do
    try
      let ce ← mkAppM ``cond #[bC, bT, bE]
      let ceTy ← inferType ce
      if ceTy.isConstOf ``Bool then return some ce else return none
    catch _ => return none
  let tryNatBool (name : Name) (args : Array Expr) : MetaM (Option Expr) := do
    try
      let b ← mkAppM name args
      return some b
    catch _ => return none
  let tryElim (fn : Name) (origLevels : List Level) (args : Array Expr) : MetaM (Option Expr) := do
    try
      if fn == ``Eq || fn == ``Bool.rec || args.size < 3 then return none
      elimMinorLayout fn origLevels (fun minorDoms motiveE totalArity => do
        if args.size < totalArity then return none
        let mTy ← inferType motiveE
        let mw ← whnf mTy
        match mw with
        | .forallE _ _ _ _ => pure ()
        | _ => return none
        let envE ← getEnv
        let some ciFn := envE.find? fn | return none
        let bMotive ← forallTelescopeReducing mTy fun mXs _body =>
          mkLambdaFVars mXs (Expr.const ``Bool [])
        let motiveFid := match motiveE with | .fvar fid => some fid | _ => none
        let mut bMinorPairs : List (Nat × Expr) := []
        let mut ok := true
        for (idx, dom0) in minorDoms do
          if ok then
            let domSub := match motiveFid with
              | some mfid =>
                Expr.replace (fun sub => match sub with | .fvar fid => if fid == mfid then some bMotive else none | _ => none) dom0
              | none => dom0
            let mArg := args[idx]!
            let r ← try
              forallTelescopeReducing domSub fun xsNew _bodyNew => do
                let bo ← propToBoolExpr fuel (mkAppN mArg xsNew)
                match bo with
                | some b =>
                  let lam ← mkLambdaFVars xsNew b
                  return some lam
                | none => return none
            catch _ => pure none
            match r with
            | some lam => bMinorPairs := bMinorPairs ++ [(idx, lam)]
            | none => ok := false
        if !ok then return none
        let mut argArr : Array Expr := #[bMotive]
        for i in List.range (totalArity - 1) do
          let idx := i + 1
          match bMinorPairs.find? (fun p => p.1 == idx) with
          | some p => argArr := argArr.push p.2
          | none => argArr := argArr.push args[idx]!
        let bMotiveTy ← inferType bMotive
        let mResBody ← forallTelescopeReducing bMotiveTy fun _ bodyM => whnf bodyM
        match mResBody with
        | .sort l =>
          let ls := [l] ++ (origLevels.drop 1)
          if ls.length != ciFn.levelParams.length then return none
          let recConst := Expr.const fn ls
          let res := mkAppN recConst argArr
          let rTy ← inferType res
          if rTy.isConstOf ``Bool && !res.hasMVar && !res.hasLevelMVar && !res.hasLooseBVars then return some res else return none
        | _ => return none)
    catch _ => return none

  let w ← try withTransparency .all (whnf (stripOptParamsExpr pIn)) catch _ => pure pIn
  match w with
  | .const cn _ =>
    if cn == ``True then return some (Expr.const ``Bool.true [])
    if cn == ``False then return some (Expr.const ``Bool.false [])
    match ← tryAllDecide with
    | some b => return some b
    | none =>
      match ← tryDecide w false with
      | some b => return some b
      | none => return ← tryDecide w true
  | .forallE _ dom body _ =>
    let dw ← whnf dom
    if dw.isConstOf ``Unit then
      return ← propToBoolExpr fuel (body.instantiate1 (Expr.const ``Unit.unit []))
    if dw.isConstOf ``PUnit then
      return ← propToBoolExpr fuel (body.instantiate1 (Expr.const ``PUnit.unit [Level.zero]))
    if dw.isConstOf ``Bool then
      match ← propToBoolExpr fuel (body.instantiate1 (Expr.const ``Bool.true [])), ← propToBoolExpr fuel (body.instantiate1 (Expr.const ``Bool.false [])) with
      | some bt, some bf => return ← mkBoolBin ``Bool.and bt bf
      | _, _ => return none
    match ← tryAllDecide with
    | some b => return some b
    | none => return none
  | _ =>
    match w.getAppFn with
    | .const fn levels =>
      let args := w.getAppArgs
      if fn == ``And && args.size == 2 then
        match ← propToBoolExpr fuel args[0]!, ← propToBoolExpr fuel args[1]! with
        | some ba, some bb =>
          match ← mkBoolBin ``Bool.and ba bb with
          | some b => return some b
          | none => pure ()
        | _, _ => pure ()
      if fn == ``Or && args.size == 2 then
        match ← propToBoolExpr fuel args[0]!, ← propToBoolExpr fuel args[1]! with
        | some ba, some bb =>
          match ← mkBoolBin ``Bool.or ba bb with
          | some b => return some b
          | none => pure ()
        | _, _ => pure ()
      if fn == ``Not && args.size == 1 then
        match ← propToBoolExpr fuel args[0]! with
        | some ba =>
          let bn ← mkAppM ``Bool.not #[ba]
          return some bn
        | none => pure ()
      if fn == ``Iff && args.size == 2 then
        match ← propToBoolExpr fuel args[0]!, ← propToBoolExpr fuel args[1]! with
        | some ba, some bb =>
          let nbb ← mkAppM ``Bool.not #[bb]
          match ← mkBoolCond ba bb nbb with
          | some b => return some b
          | none => pure ()
        | _, _ => pure ()
      if (fn == ``Nat.le || fn == ``Nat.lt) && args.size == 2 then
        let bn := if fn == ``Nat.le then ``Nat.ble else ``Nat.blt
        match ← tryNatBool bn args with
        | some b => return some b
        | none => pure ()
      if fn == ``ite && args.size == 5 then
        let c := args[1]!
        let inst := args[2]!
        let bC? ← try
          let dc := mkAppN (Expr.const ``decide []) #[c, inst]
          let t ← inferType dc
          if t.isConstOf ``Bool then pure (some dc) else pure none
        catch _ => pure none
        let bC? ← match bC? with
          | some b => pure (some b)
          | none =>
            match ← tryDecide c false with
            | some b => pure (some b)
            | none => tryDecide c true
        match bC? with
        | some bC =>
          match ← propToBoolExpr fuel args[3]!, ← propToBoolExpr fuel args[4]! with
          | some bT, some bE =>
            match ← mkBoolCond bC bT bE with
            | some b => return some b
            | none => pure ()
          | _, _ => pure ()
        | none => pure ()
      if fn == ``dite && args.size == 5 then
        let c := args[1]!
        let inst := args[2]!
        let bC? ← try
          let dc := mkAppN (Expr.const ``decide []) #[c, inst]
          let t ← inferType dc
          if t.isConstOf ``Bool then pure (some dc) else pure none
        catch _ => pure none
        let bC? ← match bC? with
          | some b => pure (some b)
          | none =>
            match ← tryDecide c false with
            | some b => pure (some b)
            | none => tryDecide c true
        match bC? with
        | some bC =>
          let tRes ← withLocalDecl `bridgeHc .default c fun h => do
            let tApp ← whnf (mkApp args[3]! h)
            let bo ← propToBoolExpr fuel tApp
            match bo with
            | some b => return if exprHasFVarId h.fvarId! b then none else some b
            | none => return none
          match tRes with
          | some bT =>
            let nTy ← mkAppM ``Not #[c]
            let eRes ← withLocalDecl `bridgeHnc .default nTy fun hn => do
              let eApp ← whnf (mkApp args[4]! hn)
              let bo ← propToBoolExpr fuel eApp
              match bo with
              | some b => return if exprHasFVarId hn.fvarId! b then none else some b
              | none => return none
            match eRes with
            | some bE =>
              match ← mkBoolCond bC bT bE with
              | some b => return some b
              | none => pure ()
            | none => pure ()
          | none => pure ()
        | none => pure ()
      if fn == ``Bool.rec && args.size >= 4 then
        let motive := args[0]!
        let bFalse := args[1]!
        let bTrue := args[2]!
        let bCond := args[3]!
        let tTy ← try inferType bCond catch _ => pure (Expr.const ``Nat [])
        if tTy.isConstOf ``Bool then
          let mTrue ← try withTransparency .all (whnf (mkApp motive (Expr.const ``Bool.true []))) catch _ => pure (mkApp motive (Expr.const ``Bool.true []))
          let mFalse ← try withTransparency .all (whnf (mkApp motive (Expr.const ``Bool.false []))) catch _ => pure (mkApp motive (Expr.const ``Bool.false []))
          let rT ← withTransparency .all (forallTelescopeReducing mTrue fun xsT bodyT => do
            let bw ← whnf bodyT
            match bw with
            | .sort l =>
              if l != Level.zero then return none
              let bo ← propToBoolExpr fuel (mkAppN bTrue xsT)
              match bo with
              | some b =>
                let fids := xsT.toList.filterMap (fun x => match x with | .fvar fid => some fid | _ => none)
                return if exprHasAnyFVarId fids b then none else some b
              | none => return none
            | _ => return none)
          match rT with
          | some bT =>
            let rF ← withTransparency .all (forallTelescopeReducing mFalse fun xsF bodyF => do
              let bw ← whnf bodyF
              match bw with
              | .sort l =>
                if l != Level.zero then return none
                let bo ← propToBoolExpr fuel (mkAppN bFalse xsF)
                match bo with
                | some b =>
                  let fids := xsF.toList.filterMap (fun x => match x with | .fvar fid => some fid | _ => none)
                  return if exprHasAnyFVarId fids b then none else some b
                | none => return none
              | _ => return none)
            match rF with
            | some bE =>
              let bT' := bT
              let bE' := bE
              match ← mkBoolCond bCond bT' bE' with
              | some cb => return some cb
              | none => pure ()
            | none => pure ()
          | none => pure ()
      match ← tryElim fn levels args with
      | some b => return some b
      | none =>
        match ← tryDecide w false with
        | some b => return some b
        | none =>
          match ← tryDecide w true with
          | some b => return some b
          | none => tryAllDecide
    | _ =>
      match ← tryDecide w false with
      | some b => return some b
      | none =>
        match ← tryDecide w true with
        | some b => return some b
        | none => tryAllDecide

private partial def buildElimTri (triRec : Expr → MetaM Expr) (fn : Name) (origLevels : List Level) (args : Array Expr) : MetaM (Option Expr) := do
  try
    if fn == ``Eq || fn == ``Bool.rec || args.size < 3 then return none
    elimMinorLayout fn origLevels (fun minorDoms motiveE totalArity => do
      if args.size < totalArity then return none
      let mTy ← inferType motiveE
      let mw ← whnf mTy
      match mw with
      | .forallE _ _ _ _ => pure ()
      | _ => return none
      let envE ← getEnv
      let some ciFn := envE.find? fn | return none
      let factTyE := Expr.const ``CnLaw.Organization.FactStatus []
      let bMotive ← forallTelescopeReducing mTy fun mXs _body =>
        mkLambdaFVars mXs factTyE
      let motiveFid := match motiveE with | .fvar fid => some fid | _ => none
      let mut bMinorPairs : List (Nat × Expr) := []
      let mut ok := true
      for (idx, dom0) in minorDoms do
        if ok then
          let domSub := match motiveFid with
            | some mfid =>
              Expr.replace (fun sub => match sub with | .fvar fid => if fid == mfid then some bMotive else none | _ => none) dom0
            | none => dom0
          let mArg := args[idx]!
          let r ← try
            forallTelescopeReducing domSub fun xsNew _bodyNew => do
              let be ← triRec (mkAppN mArg xsNew)
              let lam ← mkLambdaFVars xsNew be
              pure (some lam)
          catch _ => pure none
          match r with
          | some lam => bMinorPairs := bMinorPairs ++ [(idx, lam)]
          | none => ok := false
      if !ok then return none
      let mut argArr : Array Expr := #[bMotive]
      for i in List.range (totalArity - 1) do
        let idx := i + 1
        match bMinorPairs.find? (fun p => p.1 == idx) with
        | some p => argArr := argArr.push p.2
        | none => argArr := argArr.push args[idx]!
      let bMotiveTy ← inferType bMotive
      let mResBody ← forallTelescopeReducing bMotiveTy fun _ bodyM => whnf bodyM
      match mResBody with
      | .sort l =>
        let ls := [l] ++ (origLevels.drop 1)
        if ls.length != ciFn.levelParams.length then return none
        let res := mkAppN (Expr.const fn ls) argArr
        let rTy ← inferType res
        if rTy.isConstOf ``CnLaw.Organization.FactStatus && !res.hasMVar && !res.hasLevelMVar && !res.hasLooseBVars then return some res else return none
      | _ => return none)
  catch _ => return none

private partial def propToTriExpr (depth : Nat) (pIn : Expr) : MetaM Expr := do
  let undE := Expr.const ``CnLaw.Organization.FactStatus.undetermined []
  let estE := Expr.const ``CnLaw.Organization.FactStatus.established []
  let negE := Expr.const ``CnLaw.Organization.FactStatus.negated []
  let factTy := ``CnLaw.Organization.FactStatus
  if depth == 0 then return undE
  let fuel := depth - 1
  let ofBool (b : Expr) : MetaM (Option Expr) := do
    try
      let e ← mkAppM ``cond #[b, estE, negE]
      let t ← inferType e
      if t.isConstOf factTy then return some e else return none
    catch _ => return none
  let mkTriFn (n : Name) (xs : Array Expr) : MetaM (Option Expr) := do
    try
      let e ← mkAppM n xs
      let t ← inferType e
      if t.isConstOf factTy then return some e else return none
    catch _ => return none
  let triNotOf (a : Expr) : MetaM Expr := do
    match ← mkTriFn `RuleSandbox.Bridge.triNot #[a] with | some e => pure e | none => pure undE
  let triAndOf (a b : Expr) : MetaM Expr := do
    match ← mkTriFn `RuleSandbox.Bridge.triAnd #[a, b] with | some e => pure e | none => pure undE
  let triOrOf (a b : Expr) : MetaM Expr := do
    match ← mkTriFn `RuleSandbox.Bridge.triOr #[a, b] with | some e => pure e | none => pure undE
  let triIfOf (c a b : Expr) : MetaM Expr := do
    match ← mkTriFn `RuleSandbox.Bridge.triIf #[c, a, b] with | some e => pure e | none => pure undE

  match ← (try propToBoolExpr depth pIn catch _ => pure none) with
  | some b =>
    match ← ofBool b with
    | some e => return e
    | none => pure ()
  | none => pure ()

  let w ← try withTransparency .all (whnf (stripOptParamsExpr pIn)) catch _ => pure pIn
  match w with
  | .const cn _ =>
    if cn == ``True then return estE
    if cn == ``False then return negE
    return undE
  | .forallE _ dom body _ =>
    let bw ← whnf body
    if bw.isConstOf ``False then
      return ← triNotOf (← propToTriExpr fuel dom)
    let dw ← whnf dom
    if dw.isConstOf ``Unit then return ← propToTriExpr fuel (body.instantiate1 (Expr.const ``Unit.unit []))
    if dw.isConstOf ``PUnit then return ← propToTriExpr fuel (body.instantiate1 (Expr.const ``PUnit.unit [Level.zero]))
    if dw.isConstOf ``Bool then
      let bt ← propToTriExpr fuel (body.instantiate1 (Expr.const ``Bool.true []))
      let bf ← propToTriExpr fuel (body.instantiate1 (Expr.const ``Bool.false []))
      return ← triAndOf bt bf
    if !body.hasLooseBVars then
      let ta ← propToTriExpr fuel dom
      let tb ← propToTriExpr fuel body
      return ← triOrOf (← triNotOf ta) tb
    return undE
  | _ =>
    match w.getAppFn with
    | .const fn levels =>
      let args := w.getAppArgs
      if fn == ``And && args.size == 2 then return ← triAndOf (← propToTriExpr fuel args[0]!) (← propToTriExpr fuel args[1]!)
      if fn == ``Or && args.size == 2 then return ← triOrOf (← propToTriExpr fuel args[0]!) (← propToTriExpr fuel args[1]!)
      if fn == ``Not && args.size == 1 then return ← triNotOf (← propToTriExpr fuel args[0]!)
      if fn == ``Iff && args.size == 2 then
        let t1 ← propToTriExpr fuel args[0]!
        let t2 ← propToTriExpr fuel args[1]!
        return ← triAndOf (← triOrOf (← triNotOf t1) t2) (← triOrOf (← triNotOf t2) t1)
      if fn == ``ite && args.size == 5 then
        let tc ← propToTriExpr fuel args[1]!
        let tt ← propToTriExpr fuel args[3]!
        let te ← propToTriExpr fuel args[4]!
        return ← triIfOf tc tt te
      if fn == ``dite && args.size == 5 then
        let tc ← propToTriExpr fuel args[1]!
        let c := args[1]!
        let tRes ← try
          withLocalDecl `triHc .default c fun h => do
            let tApp ← whnf (mkApp args[3]! h)
            let e ← propToTriExpr fuel tApp
            if exprHasFVarId h.fvarId! e then return none else return some e
        catch _ => pure none
        let nTy ← mkAppM ``Not #[c]
        let eRes ← try
          withLocalDecl `triHnc .default nTy fun hn => do
            let eApp ← whnf (mkApp args[4]! hn)
            let e ← propToTriExpr fuel eApp
            if exprHasFVarId hn.fvarId! e then return none else return some e
        catch _ => pure none
        match tRes, eRes with
        | some tt, some te => return ← triIfOf tc tt te
        | _, _ => return undE
      if fn == ``Exists && args.size == 2 then
        let pred := args[1]!
        let optBool : Option Expr ← try
          let pTy ← whnf (← inferType pred)
          match pTy with
          | .forallE _ dom _ _ =>
            withLocalDecl `exK .default dom fun k => do
              let bodyE ← withTransparency .all (whnf (mkApp pred k))
              if !bodyE.getAppFn.isConstOf ``Eq then pure none
              else
                let eArgs := bodyE.getAppArgs
                if eArgs.size != 3 then pure none
                else
                  let checkSide (l r : Expr) : MetaM (Option Expr) := do
                    if !exprHasFVarId k.fvarId! l && r.getAppArgs.size == 2 && r.getAppFn.isConstOf ``Option.some then
                      match r.getAppArgs[1]? with
                      | some lastA =>
                        if lastA == k then
                          let b ← mkAppM ``Option.isSome #[l]
                          pure (some b)
                        else pure none
                      | none => pure none
                    else pure none
                  match ← checkSide eArgs[1]! eArgs[2]! with
                  | some b => pure (some b)
                  | none => checkSide eArgs[2]! eArgs[1]!
          | _ => pure none
        catch _ => pure none
        match optBool with
        | some b =>
          match ← ofBool b with
          | some e => return e
          | none => pure ()
        | none => pure ()
        return undE
      if fn == ``Bool.rec && args.size >= 4 then
        let motive := args[0]!
        let bFalse := args[1]!
        let bTrue := args[2]!
        let bCond := args[3]!
        let tTy ← try inferType bCond catch _ => pure (Expr.const ``Nat [])
        if tTy.isConstOf ``Bool then
          let mTrue ← try withTransparency .all (whnf (mkApp motive (Expr.const ``Bool.true []))) catch _ => pure (mkApp motive (Expr.const ``Bool.true []))
          let mFalse ← try withTransparency .all (whnf (mkApp motive (Expr.const ``Bool.false []))) catch _ => pure (mkApp motive (Expr.const ``Bool.false []))
          let rT ← withTransparency .all (forallTelescopeReducing mTrue fun xsT bodyT => do
            let bw ← whnf bodyT
            match bw with
            | .sort l =>
              if l != Level.zero then return none
              let be ← propToTriExpr fuel (mkAppN bTrue xsT)
              let fids := xsT.toList.filterMap (fun x => match x with | .fvar fid => some fid | _ => none)
              return if exprHasAnyFVarId fids be then none else some be
            | _ => return none)
          match rT with
          | some bT =>
            let rF ← withTransparency .all (forallTelescopeReducing mFalse fun xsF bodyF => do
              let bw ← whnf bodyF
              match bw with
              | .sort l =>
                if l != Level.zero then return none
                let be ← propToTriExpr fuel (mkAppN bFalse xsF)
                let fids := xsF.toList.filterMap (fun x => match x with | .fvar fid => some fid | _ => none)
                return if exprHasAnyFVarId fids be then none else some be
              | _ => return none)
            match rF with
            | some bE =>
              let ce? ← try
                let ce ← mkAppM ``cond #[bCond, bT, bE]
                let ct ← inferType ce
                if ct.isConstOf factTy then pure (some ce) else pure none
              catch _ => pure none
              match ce? with
              | some ce => return ce
              | none => pure ()
            | none => pure ()
          | none => pure ()
      match ← buildElimTri (fun e => propToTriExpr fuel e) fn levels args with
      | some e => return e
      | none => return undE
    | _ => return undE

private partial def attachPropBool (ref : IO.Ref Nat) (topFvs : List (Expr × String)) (d : TDesc) (valExpr : Expr) (paramVars : List String) (depth : Nat) (env : List (Expr × String)) : MetaM (Except String TDesc) := do
  if !treeHasOutFnOrProp d then return .ok d
  let freshBinderName : MetaM Name := do
    let n ← ref.get
    ref.set (n + 1)
    pure (Name.mkSimple ("bridgeVar" ++ toString n))
  match d with
  | .funOutD args ret =>
    let n := args.length
    let pvUsed := paramVars.take n
    let restPv := paramVars.drop n
    let rec openArgs (k : Nat) (curTy : Expr) (acc : List Expr) : MetaM (Except String TDesc) := do
      if k == 0 then
        let curVal := mkAppN valExpr acc.toArray
        let mut pairs : List (Expr × String) := []
        for (fv, pvName) in acc.zip pvUsed do
          pairs := pairs ++ [(fv, "(" ++ pvName ++ ")")]
        let r ← attachPropBool ref topFvs ret curVal restPv (depth + 1) (pairs ++ env)
        return match r with | .ok rd => .ok (.funOutD args rd) | .error e => .error e
      else
        let tw ← whnf curTy
        match tw with
        | .forallE _ dom body _ =>
          let u ← freshBinderName
          withLocalDecl u .default dom fun fv =>
            openArgs (k - 1) (body.instantiate1 fv) (acc ++ [fv])
        | _ => return .error "返回值外提函数 binder 展开失败"
    let ty0 ← inferType valExpr
    openArgs n ty0 []
  | .propD _ =>
    let triExpr ← propToTriExpr 120 valExpr
    let allSubs := topFvs ++ env
    let subE := substFvarsToMarkers triExpr (allSubs.map (fun p => p.1))
    let rawS ← ppSafeOneLine subE
    let mut s := replaceMarkerLiterals rawS (allSubs.map (fun p => p.2))
    if strHasSubstr s "bridgeFVarStrMark" || strHasSubstr s "✝" then
      s := "CnLaw.Organization.FactStatus.undetermined"
    return .ok (.propD s)
  | .prodD a b =>
    let ka := (outExtraParams a).length
    let pa := paramVars.take ka
    let pb := paramVars.drop ka
    let va ← mkAppM ``Prod.fst #[valExpr]
    let vb ← mkAppM ``Prod.snd #[valExpr]
    let ra ← attachPropBool ref topFvs a va pa depth env
    let rb ← attachPropBool ref topFvs b vb pb depth env
    return match ra, rb with
      | .ok da, .ok db => .ok (.prodD da db)
      | .error e, _ => .error e
      | _, .error e => .error e
  | .optD inner =>
    let pv := paramVars.take (outExtraParams inner).length
    let t ← inferType valExpr
    let tw ← whnf t
    match tw.getAppArgs[0]? with
    | none => return .error "Option 类型参数缺失"
    | some et =>
      let u ← freshBinderName
      withLocalDecl u .default et fun fv => do
        let fnName := "elm" ++ toString depth
        let r ← attachPropBool ref topFvs inner fv pv (depth + 1) ((fv, "(" ++ fnName ++ ")") :: env)
        return match r with | .ok rd => .ok (.optD rd) | .error e => .error e
  | .listD inner =>
    let pv := paramVars.take (outExtraParams inner).length
    let t ← inferType valExpr
    let tw ← whnf t
    match tw.getAppArgs[0]? with
    | none => return .error "List 类型参数缺失"
    | some et =>
      let u ← freshBinderName
      withLocalDecl u .default et fun fv => do
        let fnName := "elm" ++ toString depth
        let r ← attachPropBool ref topFvs inner fv pv (depth + 1) ((fv, "(" ++ fnName ++ ")") :: env)
        return match r with | .ok rd => .ok (.listD rd) | .error e => .error e
  | .structD stName ctorName appTypeStr fs sDom =>
    let rec goFs (restFs : List (Name × TDesc)) (pv : List String) (acc : List (Name × TDesc)) : MetaM (Except String TDesc) := do
      match restFs with
      | [] => return .ok (.structD stName ctorName appTypeStr acc sDom)
      | (fname, fd) :: tl =>
        if isProofFieldD fd then goFs tl pv acc
        else
          let feLen := (outExtraParams fd).length
          let fPv := pv.take feLen
          let restPv := pv.drop feLen
          let valExprF ← try mkAppM (stName ++ fname) #[valExpr] catch _ => pure (mkApp (Expr.const (stName ++ fname) []) valExpr)
          let r ← attachPropBool ref topFvs fd valExprF fPv depth env
          match r with
          | .ok nfd => goFs tl restPv (acc ++ [(fname, nfd)])
          | .error e => return .error e
    goFs fs paramVars []
  | .adtD tn appStr cases bSamp =>
    let envLean ← getEnv
    match envLean.find? tn with
    | some (.inductInfo ind) =>
      if ind.ctors.length != cases.length then return .error "ADT 构造器数与分支数不一致"
      let vt ← whnf (← inferType valExpr)
      let tyArgs := vt.getAppArgs
      let rec dropParams (cur : Expr) (ps : List Expr) : MetaM Expr := do
        match ps with
        | [] => pure cur
        | p :: tl =>
          let cw ← whnf cur
          match cw with
          | .forallE _ _ b _ => dropParams (b.instantiate1 p) tl
          | _ => pure cur
      let rec openBranchFields (curTy : Expr) (fs : List (String × TDesc)) (idx : Nat) (pv : List String) (acc : List (String × TDesc)) : MetaM (Except String (List (String × TDesc))) := do
        match fs with
        | [] => return .ok acc
        | f :: tl =>
          let cw ← whnf curTy
          match cw with
          | .forallE _ dom body _ =>
            let u ← freshBinderName
            withLocalDecl u .default dom fun fv => do
              if isProofFieldD f.2 then
                openBranchFields (body.instantiate1 fv) tl (idx + 1) pv acc
              else
                let feLen := (outExtraParams f.2).length
                let fPv := pv.take feLen
                let restPv := pv.drop feLen
                let vn := "cv" ++ toString depth ++ "_" ++ toString idx
                let r ← attachPropBool ref topFvs f.2 fv fPv depth ((fv, "(" ++ vn ++ ")") :: env)
                match r with
                | .ok nfd => openBranchFields (body.instantiate1 fv) tl (idx + 1) restPv (acc ++ [(f.1, nfd)])
                | .error e => return .error e
          | _ => return .error "ADT 分支字段 binder 展开失败"
      let rec goCases (restCs : List (String × String × List (String × TDesc))) (cIdx : Nat) (pv : List String) (acc : List (String × String × List (String × TDesc))) : MetaM (Except String TDesc) := do
        match restCs with
        | [] => return .ok (.adtD tn appStr acc bSamp)
        | (tag, ctorFull, fs) :: tl =>
          let brExtraTotal := (fs.foldl (fun a f => a ++ outExtraParams f.2) []).length
          let brPv := pv.take brExtraTotal
          let restPv := pv.drop brExtraTotal
          let some ctorName := ind.ctors[cIdx]? | return .error "ADT 构造器索引越界"
          let some ciC := envLean.find? ctorName | return .error "找不到 ADT 构造器定义"
          let fieldsTy0 ← dropParams ciC.type (tyArgs.toList.take ind.numParams)
          let r ← openBranchFields fieldsTy0 fs 0 brPv []
          match r with
          | .ok nfs => goCases tl (cIdx + 1) restPv (acc ++ [(tag, ctorFull, nfs)])
          | .error e => return .error e
      goCases cases 0 paramVars []
    | _ => return .error "找不到 ADT 类型归纳信息"
  | _ => return .error "该返回类型组合暂不支持 Prop 内嵌输出"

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
  | .structD _ _ _ fs sDom =>
    let visFs := fs.filter (fun p => !isProofFieldD p.2)
    let baseObj := Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "struct"), ("kind", Json.str "struct"), ("unit", Json.str "none"), ("fields", Json.arr (visFs.toArray.map (fun p => paramFieldJson p.1.toString p.2 ctx)))]
    if sDom.isEmpty then baseObj
    else
      let objs := sDom.filterMap (fun s => match Lean.Json.parse s with | .ok j => some j | _ => none)
      match baseObj with
      | .obj o => Lean.Json.mkObj (o.toList ++ [("sampleDomain", Json.arr objs.toArray)])
      | other => other
  | .enumD tn _ cases =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "enum"), ("unit", Json.str "none"), ("values", Json.arr (cases.toArray.map (fun c => Json.str c.1)))]
  | .packedDepD cases =>
    let cj := Json.arr (cases.toArray.map (fun c =>
      match c with
      | (tag, _full, fs) =>
        Lean.Json.mkObj [("tag", Json.str tag), ("fields", Json.arr (fs.toArray.map (fun f => paramFieldJson f.1 f.2 ctx)))]))
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "依赖参数分支联合"), ("kind", Json.str "adt"), ("unit", Json.str "none"), ("cases", cj)]
  | .adtD tn _ cases branchSamples =>
    let cj := Json.arr (cases.toArray.mapIdx (fun ci c =>
      match c with
      | (tag, _full, fs) =>
        let visFs := fs.filter (fun f => !isProofFieldD f.2)
        let baseC := Lean.Json.mkObj [("tag", Json.str tag), ("fields", Json.arr (visFs.toArray.map (fun f => paramFieldJson f.1 f.2 ctx)))]
        let bs := branchSamples.getD ci []
        if bs.isEmpty then baseC
        else
          let objs := bs.filterMap (fun s => match Lean.Json.parse s with | .ok j => some j | _ => none)
          match baseC with
          | .obj o => Lean.Json.mkObj (o.toList ++ [("sampleFields", Json.arr objs.toArray)])
          | other => other))
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "adt"), ("unit", Json.str "none"), ("cases", cj)]
  | .finD n =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str ("Fin " ++ toString n)), ("kind", Json.str "fin"), ("size", toJson n), ("unit", Json.str "none")]
  | .sumD a b =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (leanTypeStr (.sumD a b))), ("kind", Json.str "sum"), ("unit", Json.str "none"), ("left", paramFieldJson "left" a ctx), ("right", paramFieldJson "right" b ctx)]
  | .subD base _ _ allowed =>
    if !allowed.isEmpty then
      match base with
      | .enumD _ _ _ =>
        Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "SubtypeEnum"), ("kind", Json.str "enum"), ("unit", Json.str "none"), ("values", Json.arr (allowed.toArray.map Json.str))]
      | .int =>
        let nums := allowed.filterMap (fun s => s.toInt?)
        let numJsons := nums.map (fun n => Json.num n)
        Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Int(受约束)"), ("leanType", Json.str "Int"), ("kind", Json.str "int"), ("unit", Json.str "none"), ("allowedNumbers", Json.arr numJsons.toArray)]
      | .nat =>
        let nums := allowed.filterMap (fun s => s.toInt?)
        let numJsons := nums.map (fun n => Json.num n)
        Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Nat(受约束)"), ("leanType", Json.str "Nat"), ("kind", Json.str "int"), ("unit", Json.str "none"), ("allowedNumbers", Json.arr numJsons.toArray)]
      | _ => paramFieldJson fname base ctx
    else paramFieldJson fname base ctx
  | .funTableD _ domCases ret =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (flattenOneLine (leanTypeStr d))), ("kind", Json.str "fun-table"), ("unit", Json.str "none"), ("domainKeys", Json.arr (domCases.toArray.map (fun c => Json.str c.1))), ("ret", paramFieldJson "item" ret ctx)]
  | .funExprD doms ret =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str (flattenOneLine (leanTypeStr d))), ("kind", Json.str "fn-expr"), ("unit", Json.str "none"), ("args", Json.arr (doms.toArray.map (fun d => paramFieldJson "arg" d ctx))), ("ret", paramFieldJson "item" ret ctx)]
  | .propD _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Prop"), ("kind", Json.str "bool"), ("unit", Json.str "none")]
  | .finDepD _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Fin(动态上界)"), ("kind", Json.str "int"), ("unit", Json.str "none")]
  | .subDepD base _ _ => paramFieldJson fname base ctx
  | .proofFieldD _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "proof"), ("kind", Json.str "other"), ("unit", Json.str "none")]
  | _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "other"), ("kind", Json.str "other"), ("unit", Json.str "none")]

-- Preserve the actual expected-function binders. A packed dependency, a proof, or a
-- lifted result may change arity. Never shift a later binder into a guessed JSON slot.
structure SourceBinder where
  name : String
  type : String
  reliable : Bool
  deriving Inhabited

def sourceBinders (fn : Expr) : MetaM (Array SourceBinder) := do
  let body ← withTransparency .all (whnf fn)
  lambdaTelescope body fun xs _ => do
    let mut args := #[]
    for x in xs do
      let localDecl ← getFVarLocalDecl x
      if localDecl.binderInfo == .default then
        let n := localDecl.userName
        let reliable := match n with
          | .str .anonymous value =>
            !n.isInternal && !n.hasMacroScopes && !value.isEmpty && !value.startsWith "_"
          | _ => false
        args := args.push { name := n.toString, type := ← ppFullOneLine localDecl.type, reliable }
    return args

def binderFields (binders : Array SourceBinder) (idx : Nat) : List (String × Json) :=
  match binders[idx]? with
  | none => [("nameStatus", Json.str "unavailable")]
  | some b =>
    let status := if !b.reliable then "anonymous"
      else if (binders.filter (fun x => x.name == b.name)).size != 1 then "duplicate"
      else "original"
    [("nameStatus", Json.str status), ("originalType", Json.str b.type)] ++
      (if b.reliable then [("originalName", Json.str b.name)] else [])

private def paramSpecJson (d : TDesc) (idx : Nat) (ctx : String) (binders : Array SourceBinder) : Json :=
  let base := paramFieldJson ("p" ++ toString idx) d ctx
  match base with
  | .obj fields => Lean.Json.mkObj (("index", toJson idx) :: (binderFields binders idx ++ fields.toList))
  | other => other

private partial def resultSpecJson (d : TDesc) : Json :=
  match d with
  | .tri => Lean.Json.mkObj [("typeLabel", Json.str "FactStatus"), ("kind", Json.str "tri")]
  | .propD _ => Lean.Json.mkObj [("typeLabel", Json.str "Prop(按输入事实判定为三值)"), ("kind", Json.str "tri"), ("fromProp", Json.bool true)]
  | .funOutD _ ret => resultSpecJson ret
  | .bool => Lean.Json.mkObj [("typeLabel", Json.str "Bool"), ("kind", Json.str "bool")]
  | .nat => Lean.Json.mkObj [("typeLabel", Json.str "Nat"), ("kind", Json.str "nat")]
  | .int => Lean.Json.mkObj [("typeLabel", Json.str "Int"), ("kind", Json.str "int")]
  | .stringD => Lean.Json.mkObj [("typeLabel", Json.str "String"), ("kind", Json.str "string")]
  | .optD .nat => Lean.Json.mkObj [("typeLabel", Json.str "Option Nat"), ("kind", Json.str "option-int")]
  | .optD inner => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.optD inner))), ("kind", Json.str "option"), ("item", resultSpecJson inner)]
  | .listD inner => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.listD inner))), ("kind", Json.str "list"), ("element", resultSpecJson inner)]
  | .prodD a b => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr (.prodD a b))), ("kind", Json.str "tuple"), ("items", Json.arr #[resultSpecJson a, resultSpecJson b])]
  | .structD _ _ _ fs _ =>
    let visFs := fs.filter (fun p => !isProofFieldD p.2)
    let triNames := (visFs.filter (fun p => match p.2 with | .tri | .propD _ => true | _ => false)).map (fun p => p.1.toString)
    let hasViolated := triNames.any (fun s => s == "violated")
    let hasHolds := triNames.any (fun s => s == "holds")
    let hasApplies := triNames.any (fun s => s == "applies")
    let hint := if hasViolated then Json.str "violated" else if hasHolds then Json.str "holds" else if hasApplies then Json.str "applies" else match triNames with | [one] => Json.str one | _ => Json.null
    Lean.Json.mkObj [
      ("typeLabel", Json.str "struct"),
      ("kind", Json.str "struct"),
      ("fields", Json.arr (visFs.toArray.map (fun p => Json.str p.1.toString))),
      ("members", Json.mkObj (visFs.map (fun p => (p.1.toString, resultSpecJson p.2)))),
      ("triFields", Json.arr (triNames.toArray.map Json.str)),
      ("triField", hint)
    ]
  | .enumD tn _ cases => Lean.Json.mkObj [("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "enum"), ("values", Json.arr (cases.toArray.map (fun c => Json.str c.1)))]
  | .adtD tn _ _ _ => Lean.Json.mkObj [("typeLabel", Json.str (shortNameStr tn)), ("kind", Json.str "adt")]
  | .finD n => Lean.Json.mkObj [("typeLabel", Json.str ("Fin " ++ toString n)), ("kind", Json.str "nat")]
  | .sumD _ _ => Lean.Json.mkObj [("typeLabel", Json.str (leanTypeStr d)), ("kind", Json.str "sum")]
  | .subD base _ _ _ => resultSpecJson base
  | .funTableD _ _ ret => Lean.Json.mkObj [("typeLabel", Json.str (flattenOneLine (leanTypeStr d))), ("kind", Json.str "fun-table"), ("ret", resultSpecJson ret)]
  | _ => Lean.Json.mkObj [("typeLabel", Json.str "other"), ("kind", Json.str "other")]

private structure ModelEntry where
  name : Name
  modelId : String
  modName : String
  index : Nat
  paramDescs : List TDesc
  topPlan : List TDesc
  origOutDesc : TDesc
  outDesc : TDesc

private def chunksOfFuel (fuel : Nat) (n : Nat) (l : List α) : List (List α) :=
  match fuel with
  | 0 => []
  | fuel + 1 => if l.isEmpty then [] else l.take n :: chunksOfFuel fuel n (l.drop n)

private structure RawSup where
  baseJson : Json
  entry : ModelEntry

private def topParamLetLines (topPlan : List TDesc) (table : List (String × TDesc)) : List String :=
  let rec go (ps : List TDesc) (seq jsonIdx : Nat) (acc : List String) : List String :=
    match ps with
    | [] => acc
    | p :: tl =>
      match p with
      | .proofFieldD propTmpl =>
        go tl (seq + 1) jsonIdx (acc ++ [
          "    let pv" ++ toString seq ++ " ← (" ++ replaceMarks propTmpl ++ ")",
          "    let v" ++ toString seq ++ " := (PLift.down pv" ++ toString seq ++ ")"
        ])
      | .finDepD nTmpl =>
        let nE := replaceMarks nTmpl
        let jName := "args[" ++ toString jsonIdx ++ "]!"
        go tl (seq + 1) (jsonIdx + 1) (acc ++ [
          "    let jtmp" ++ toString seq ++ " := " ++ jName,
          "    let v" ++ toString seq ++ " ← (" ++ "(RuleSandbox.Bridge.parseNat (jtmp" ++ toString seq ++ ")).bind (fun rawN => ((if h : rawN < (" ++ nE ++ ") then .ok (⟨rawN, h⟩ : Fin (" ++ nE ++ ")) else .error \"Fin 参数超出动态上界\") : Except String (Fin (" ++ nE ++ ")))))" ++ ")"
        ])
      | .subDepD base predTmpl fullTmpl =>
        let predE := replaceMarks predTmpl
        let fullE := replaceMarks fullTmpl
        let jName := "args[" ++ toString jsonIdx ++ "]!"
        go tl (seq + 1) (jsonIdx + 1) (acc ++ [
          "    let jtmp" ++ toString seq ++ " := " ++ jName,
          "    let v" ++ toString seq ++ " ← (" ++ "(" ++ genParseFnRef base table ++ " (jtmp" ++ toString seq ++ ")).bind (fun rawV => ((if h : (" ++ predE ++ ") rawV then .ok (⟨rawV, h⟩ : " ++ fullE ++ ") else .error \"Subtype 谓词约束不满足\") : Except String " ++ fullE ++ ")))" ++ ")"
        ])
      | _ =>
        let jName := "args[" ++ toString jsonIdx ++ "]!"
        go tl (seq + 1) (jsonIdx + 1) (acc ++ ["    let v" ++ toString seq ++ " ← " ++ dslAt p ("[" ++ toString jsonIdx ++ "]") (genParseFnRef p table ++ " (" ++ jName ++ ")")])
  go topPlan 0 0 []

private def generateBatchWrapperSource (nsName : String) (_importMods : List String) (entries : List ModelEntry) : String :=
  let usedMods := entries.foldl (fun acc e => if acc.contains e.modName then acc else acc ++ [e.modName]) []
  let importLines := String.intercalate "\n" (["import BJson", "import BridgeRuntime"] ++ (usedMods.map (fun m => "import " ++ m))) ++ "\nset_option linter.unusedVariables false\nset_option maxRecDepth 200000"
  let typeTable := entries.foldl (fun acc e =>
    let afterT := e.topPlan.foldl (fun a t => collectTypes t a) acc
    collectTypes e.origOutDesc (collectTypes e.outDesc (e.paramDescs.foldl (fun a t => collectTypes t a) afterT))) []
  let typeDefs := String.intercalate "\n" (typeTable.mapIdx (fun idx item => genOneTableDef idx item.2 typeTable))
  let runDefs := entries.map (fun e =>
    let n := e.paramDescs.length
    let extraParams := outExtraParams e.origOutDesc
    let topJsonDs := e.topPlan.filter (fun p => !isProofFieldD p)
    let topJsonCount := topJsonDs.length
    let extraVarNames := (List.range extraParams.length).map (fun k => "ev" ++ toString k)
    let refStr := escapeNameForSource e.name
    let header := [
      "def run_" ++ toString e.index ++ " (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=",
      "  if args.size != " ++ toString n ++ " then .error (\"参数个数应为 " ++ toString n ++ "，实收 \" ++ toString args.size)"
    ]
    match e.topPlan.findIdx? (fun p => match p with | .packedDepD _ => true | _ => false) with
    | none =>
      let n0 := e.topPlan.length
      let topLetLines := topParamLetLines e.topPlan typeTable
      let extraLetLines := extraParams.mapIdx (fun k d =>
        "    let ev" ++ toString k ++ " ← " ++ genParseFnRef d typeTable ++ " (args[" ++ toString (topJsonCount + k) ++ "]!)")
      let topVarList := (List.range n0).map (fun i => "v" ++ toString i)
      let topVars := String.intercalate " " topVarList
      let baseCall := if n0 == 0 then "(" ++ refStr ++ ").expected" else "((" ++ refStr ++ ").expected " ++ topVars ++ ")"
      let jsonExpr := buildFlatJsonVal e.origOutDesc "rawOut" extraVarNames 0 typeTable topVarList
      String.intercalate "\n" (header ++ ["  else do"] ++ topLetLines ++ extraLetLines ++ [
        "    let rawOut := " ++ baseCall,
        "    pure (" ++ jsonExpr ++ ")",
        ""
      ])
    | some packedPos =>
      -- 支持 1 个 packedDepD：before/after 普通参数
      let pd := e.topPlan.getD packedPos .nat
      match pd with
      | .packedDepD casesSpec =>
        let beforePs := (e.topPlan.take packedPos).filter (fun p => !isProofFieldD p)
        let afterPs := (e.topPlan.drop (packedPos + 1)).filter (fun p => !isProofFieldD p)
        let tagExpr := "RuleSandbox.Bridge.tagFieldStr (args[" ++ toString packedPos ++ "]!)"
        let mkBranchLines (tag : String) (ctorFull : String) (bFields : List (String × TDesc)) : List String :=
          let bLet := List.range beforePs.length |>.flatMap (fun i =>
            let d := beforePs.getD i .nat
            ["        let bj" ++ toString i ++ " := args[" ++ toString i ++ "]!",
             "        let bv" ++ toString i ++ " ← " ++ genParseFnRef d typeTable ++ " bj" ++ toString i])
          let pFieldLet :=
            (if bFields.isEmpty then [] else ["        let pfj ← RuleSandbox.Bridge.objField (args[" ++ toString packedPos ++ "]!) \"fields\""]) ++
            (List.range bFields.length |>.flatMap (fun k =>
              let f := bFields.getD k ("", .nat)
              ["        let pf" ++ toString k ++ " ← RuleSandbox.Bridge.objField pfj \"" ++ f.1 ++ "\"",
               "        let pv" ++ toString k ++ " ← " ++ genParseFnRef f.2 typeTable ++ " pf" ++ toString k]))
          let afterLet := List.range afterPs.length |>.flatMap (fun i =>
            let d := afterPs.getD i .nat
            let jIdx := packedPos + 1 + i
            ["        let aj" ++ toString i ++ " := args[" ++ toString jIdx ++ "]!",
             "        let av" ++ toString i ++ " ← " ++ genParseFnRef d typeTable ++ " aj" ++ toString i])
          let evLet := extraParams.mapIdx (fun k d =>
            "        let ev" ++ toString k ++ " ← " ++ genParseFnRef d typeTable ++ " (args[" ++ toString (topJsonCount + k) ++ "]!)")
          let beforeCallVars := (List.range beforePs.length).map (fun i => "bv" ++ toString i)
          let afterCallVars := (List.range afterPs.length).map (fun i => "av" ++ toString i)
          let packCallVars := ctorFull :: ((List.range bFields.length).map (fun k => "pv" ++ toString k))
          let allCallVarList := beforeCallVars ++ packCallVars ++ afterCallVars
          let allCallVars := String.intercalate " " allCallVarList
          let baseCall := "((" ++ refStr ++ ").expected " ++ allCallVars ++ ")"
          let jsonExpr := buildFlatJsonVal e.origOutDesc "rawOut" extraVarNames 0 typeTable allCallVarList
          [("      | \"" ++ tag ++ "\" => do")] ++
            bLet ++ pFieldLet ++ afterLet ++ evLet ++ ["        let rawOut := " ++ baseCall, "        pure (" ++ jsonExpr ++ ")", ""]
        let branchesCode := casesSpec.flatMap (fun c => match c with | (tag, full, fs) => mkBranchLines tag full fs)
        let lines := header ++ ["  else", "      match " ++ tagExpr ++ " with"] ++ branchesCode ++ ["      | _ => .error (\"非法依赖分支 tag: \" ++ " ++ tagExpr ++ ")", ""]
        String.intercalate "\n" lines
      | _ => ""
    )
  importLines ++ "\n\nnamespace " ++ nsName ++ "\n\nopen RuleSandbox.BJson\n\n" ++ typeDefs ++ "\n" ++ String.intercalate "\n" runDefs ++ "\nend " ++ nsName ++ "\n"

private def lawStrOf (l : CnLaw.LawSource.LawIdentity) : String :=
  match l with
  | .registered id => id
  | .pending k _ => "pending:" ++ k

private def lawRegKindOf (l : CnLaw.LawSource.LawIdentity) : String :=
  match l with
  | .registered _ => "registered"
  | .pending _ _ => "pending"

private def lawOfficialTitleOf (l : CnLaw.LawSource.LawIdentity) : String :=
  match l with
  | .registered _ => ""
  | .pending _ officialTitle => officialTitle

private def supportRoleStr (r : CnLaw.Interpretation.SupportRole) : String :=
  match r with
  | .relatedProvision => "relatedProvision"
  | .companionNorm => "companionNorm"
  | .authoritativeInterpretation => "authoritativeInterpretation"
  | .historicalText => "historicalText"

private def artStrOf (a : CnLaw.ArticleId) : String :=
  toString a.base ++ (
    match a.extension with
    | .plain => ""
    | .inserted n _ => "_" ++ toString n
    | .dotted d _ => "." ++ d)

private def supportEntryJson (s : CnLaw.Interpretation.InterpretiveSupport CnLaw.LawSource.SourceText) : Lean.Json :=
  let pr := s.source.provision
  Lean.Json.mkObj [
    ("lawId", Lean.Json.str (lawStrOf pr.law)),
    ("lawRegKind", Lean.Json.str (lawRegKindOf pr.law)),
    ("lawOfficialTitle", Lean.Json.str (lawOfficialTitleOf pr.law)),
    ("edition", Lean.Json.str pr.edition),
    ("article", Lean.Json.str (artStrOf pr.article)),
    ("paragraph", Lean.Json.str pr.paragraph),
    ("quote", Lean.Json.str s.source.quotation),
    ("role", Lean.Json.str (supportRoleStr s.role)),
    ("scopeNote", Lean.Json.str s.scopeNote)
  ]

def metaJsonOfModel {α : Type} (m : CnLaw.LegalModel α) : String :=
  let src := m.reading.source
  let pr := src.provision
  Json.compress (Json.mkObj [
    ("lawId", Json.str (lawStrOf pr.law)),
    ("lawRegKind", Json.str (lawRegKindOf pr.law)),
    ("lawOfficialTitle", Json.str (lawOfficialTitleOf pr.law)),
    ("edition", Json.str pr.edition),
    ("article", Json.str (artStrOf pr.article)),
    ("paragraph", Json.str pr.paragraph),
    ("quote", Json.str src.quotation),
    ("conclusion", Json.str m.reading.conclusion),
    ("scopeNote", Json.str m.reading.scopeNote),
    ("externalFactsArr", Json.arr (m.reading.externalFacts.toArray.map Json.str)),
    ("externalFacts", Json.str (String.intercalate "；" m.reading.externalFacts)),
    ("assumptions", Json.arr (m.reading.assumptions.toArray.map Json.str)),
    ("supporting", Json.arr (m.reading.supporting.toArray.map supportEntryJson))
  ])

def namespaceNameOf (batchTag : String) : String :=
  "RuleSandbox.Batch_" ++ batchTag

def moduleNameOf (batchTag : String) : String :=
  "Batch_" ++ batchTag

private def findDepPrevIdx (ft : Expr) (prevFvs : List Expr) : Option Nat :=
  let e := stripOptParamsExpr ft
  let fids : List FVarId := prevFvs.filterMap (fun x => match x with | .fvar fid => some fid | _ => none)
  let rec findIn (cur : Expr) : Option Nat :=
    match cur with
    | .fvar fid =>
      let rec idxOf (l : List FVarId) (i : Nat) : Option Nat :=
        match l with
        | [] => none
        | f :: tl => if f == fid then some i else idxOf tl (i + 1)
      idxOf fids 0
    | .app f a => (findIn f).orElse (fun _ => findIn a)
    | .forallE _ d b _ | .lam _ d b _ => (findIn d).orElse (fun _ => findIn b)
    | .letE _ t v b _ => (findIn t).orElse (fun _ => (findIn v).orElse (fun _ => findIn b))
    | .mdata _ b | .proj _ _ b => findIn b
    | _ => none
  findIn e

private def branchFieldsSingle (ctorName : Name) (enumFv : Expr) (ft : Expr) : MetaM (Except String (String × TDesc)) := do
  let ctorE := Expr.const ctorName []
  let ftSub := Expr.replace (fun sub => match sub with | .fvar fid => (match enumFv with | .fvar efid => if fid == efid then some ctorE else none | _ => none) | _ => none) ft
  let d ← describeTypeCore false 60 ftSub
  match d with
  | .ok td => return .ok ("x", td)
  | .error e => return .error e

private def describeTopPlan (fuel : Nat) (alphaExpr : Expr) : MetaM (Except String (List TDesc × Expr)) := do
  forallTelescope alphaExpr fun xs body => do
    let mut explicitFvs : List Expr := []
    for fv in xs.toList do
      let ld ← getFVarLocalDecl fv
      if ld.binderInfo == BinderInfo.default then explicitFvs := explicitFvs ++ [fv]
    let mut outPlan : List TDesc := []
    for seq in List.range explicitFvs.length do
      let fv := explicitFvs.getD seq (.const ``Nat [])
      let ft ← inferType fv
      let prevFvs := explicitFvs.take seq
      let depIdxOpt := findDepPrevIdx ft prevFvs
      match depIdxOpt with
      | none =>
        let sub ← fieldTypeDesc fuel ft explicitFvs seq (describeTypeCore false)
        match sub with
        | .error e => return .error ("顶层参数 #" ++ toString (seq + 1) ++ ": " ++ e)
        | .ok td => outPlan := outPlan ++ [td]
      | some pIdx =>
        match prevFvs[pIdx]? with
        | none => return .error "依赖前参数索引异常"
        | some enumFv =>
          let prevTy ← inferType enumFv
          let prevTyW ← whnf prevTy
          let env ← getEnv
          match prevTyW.getAppFn with
          | .const en _ =>
            match env.find? en with
            | some (.inductInfo ind) =>
              if ind.ctors.isEmpty || ind.numParams != 0 then
                return .error "被依赖参数非无参枚举，无法分支打包"
              let tagCtors := ind.ctors.map (fun c => (shortNameStr c, c))
              -- 在 outPlan 中定位被依赖枚举参数对应的顶层项（前面参数项数 == pIdx，因无证明参数时一一对应；若 outPlan 末项已是 packedDepD 则追加字段）
              if outPlan.length != pIdx + 1 then
                return .error "依赖参数与非紧邻项绑定暂不支持"
              let lastOpt := outPlan.getLast?
              let casesRes ← (show MetaM (Except String (List (String × String × List (String × TDesc)))) from do
                match lastOpt with
                | some (.packedDepD existingCases) =>
                  -- 追加当前参数到每个已有分支
                  let mut newCases : List (String × String × List (String × TDesc)) := []
                  for c in existingCases do
                    match c with
                    | (tag, full, fs) =>
                      match tagCtors.find? (fun tc => tc.1 == tag) with
                      | some (_, cname) =>
                        let one ← branchFieldsSingle cname enumFv ft
                        match one with
                        | .error e => return .error e
                        | .ok (_, td) =>
                          let newFs := fs ++ [("p" ++ toString fs.length, td)]
                          newCases := newCases ++ [(tag, full, newFs)]
                      | none => return .error "分支 tag 与枚举构造器不匹配"
                  return .ok newCases
                | _ =>
                  let mut rows : List (String × String × List (String × TDesc)) := []
                  for (tag, cname) in tagCtors do
                    let one ← branchFieldsSingle cname enumFv ft
                    match one with
                    | .error e => return .error e
                    | .ok (_, td) => rows := rows ++ [(tag, escapeNameForSource cname, [("p0", td)])]
                  return .ok rows)
              match casesRes with
              | .error e => return .error ("依赖分支参数解析失败: " ++ e)
              | .ok newCases =>
                if lastOpt matches some (.packedDepD _) then
                  outPlan := outPlan.dropLast ++ [(.packedDepD newCases)]
                else
                  outPlan := outPlan.dropLast ++ [(.packedDepD newCases)]
            | _ => return .error "依赖参数类型非枚举"
          | _ => return .error "依赖参数类型非枚举常量"
    return .ok (outPlan, body)

unsafe def extractOneModel (n : Name) (ci : ConstantInfo) (mname : String) : TermElabM (Json × Option ModelEntry) := do
  let metaExpr ← mkAppM `RuleSandbox.BridgeMeta.metaJsonOfModel #[mkConst n]
  let metaRes ← Lean.Meta.evalExpr String (mkConst ``String) metaExpr
  let metaParsed := match Lean.Json.parse metaRes with | .ok j => j | .error _ => Json.mkObj []
  let supportingJson := match metaParsed with | .obj o => (match o.get? "supporting" with | some j => j | _ => Json.arr #[]) | _ => Json.arr #[]
  let (lawId, lawRegKind, lawOfficialTitle, edition, article, paragraph, quote, conclusion, scopeNote, extFacts, extArr, assumpArr) :=
    match metaParsed with
    | .obj o =>
      let gs := fun k => match o.get? k with | some (.str s) => s | _ => ""
      let ga := match o.get? "externalFactsArr" with | some (.arr a) => a | _ => #[]
      let gaa := match o.get? "assumptions" with | some (.arr a) => a | _ => #[]
      (gs "lawId", gs "lawRegKind", gs "lawOfficialTitle", gs "edition", gs "article", gs "paragraph", gs "quote", gs "conclusion", gs "scopeNote", gs "externalFacts", ga, gaa)
    | _ => ("", "", "", "", "", "", "", "", "", "", #[], #[])
  let ctxText := quote ++ " " ++ conclusion ++ " " ++ extFacts
  let mut reason := ""
  let mut paramsJson := Json.arr #[]
  let mut resultJson := Lean.Json.mkObj []
  let mut topPlan : List TDesc := []
  let mut outDesc : TDesc := .tri
  let mut allParamDescs : List TDesc := []
  let mut isOk := false

  match ci.type.getAppArgs with
  | #[alphaExpr] =>
    match ← describeTopPlan 150 alphaExpr with
    | .error e => reason := e
    | .ok (plan, outTy) =>
      let od ← describeTypeCore true 150 outTy
      match od with
      | .error e => reason := e
      | .ok rawOutD =>
        let outDRes : Except String TDesc ←
          if treeHasPropD rawOutD then
            try
              let ref ← IO.mkRef (0 : Nat)
              forallTelescope alphaExpr fun xs _body => do
                let mut explicitFvs : List Expr := []
                for fv in xs.toList do
                  let ld ← getFVarLocalDecl fv
                  if ld.binderInfo == BinderInfo.default then explicitFvs := explicitFvs ++ [fv]
                let expFn ← mkAppM ``CnLaw.LegalModel.expected #[Expr.const n []]
                let outValExpr := mkAppN expFn explicitFvs.toArray
                let extra := outExtraParams rawOutD
                let evNames := (List.range extra.length).map (fun k => "ev" ++ toString k)
                let topPairs := (List.range explicitFvs.length).map (fun j => (explicitFvs.getD j (Expr.const ``Nat []), topMark j))
                attachPropBool ref topPairs rawOutD outValExpr evNames 0 []
            catch ex =>
              let msg ← ex.toMessageData.toString
              pure (.error ("Prop 模板提取异常: " ++ msg.take 120))
          else pure (.ok rawOutD)
        match outDRes with
        | .error e => reason := e
        | .ok outD =>
          let extra := outExtraParams outD
          let jsonDs := (plan.filter (fun p => !isProofFieldD p)) ++ extra
          if jsonDs.length > 64 then
            reason := "参数总数过多（含外提 >64）"
          else
            let checkExtra := extra.all (fun d => !treeHasOutFnOrProp d)
            if !checkExtra then
              reason := "外提参数本身仍含函数/命题（暂不支持）"
            else
              isOk := true
              topPlan := plan
              outDesc := outD
              allParamDescs := jsonDs
              let binders ← try
                  let expectedFn ← mkAppM ``CnLaw.LegalModel.expected #[mkConst n]
                  let xs ← sourceBinders expectedFn
                  if xs.size == plan.length && !plan.any (fun d => match d with
                      | .packedDepD _ => true
                      | _ => false) then
                    pure <| (xs.zip plan.toArray).filterMap (fun (b, d) => if isProofFieldD d then none else some b)
                  else pure #[]
                catch _ => pure #[]
              let pj := jsonDs.mapIdx (fun i d => paramSpecJson d i ctxText binders)
              paramsJson := Json.arr pj.toArray
              resultJson := resultSpecJson outDesc
  | _ => reason := "非标准 LegalModel 类型参数"

  if isOk then
    let entry : ModelEntry := { name := n, modelId := n.toString, modName := mname, index := 0, paramDescs := allParamDescs, topPlan := topPlan, origOutDesc := outDesc, outDesc := outDesc }
    pure (Lean.Json.mkObj [
      ("id", Json.str n.toString),
      ("module", Json.str mname),
      ("name", Json.str n.toString),
      ("lawId", Json.str lawId),
      ("lawRegKind", Json.str lawRegKind),
      ("lawOfficialTitle", Json.str lawOfficialTitle),
      ("edition", Json.str edition),
      ("article", Json.str article),
      ("paragraph", Json.str paragraph),
      ("quote", Json.str quote),
      ("conclusion", Json.str conclusion),
      ("scopeNote", Json.str scopeNote),
      ("externalFacts", Json.str extFacts),
      ("externalFactsArr", Json.arr extArr),
      ("assumptions", Json.arr assumpArr),
      ("supporting", supportingJson),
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
      ("lawRegKind", Json.str lawRegKind),
      ("lawOfficialTitle", Json.str lawOfficialTitle),
      ("article", Json.str article),
      ("supporting", supportingJson),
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
        ("lawRegKind", Json.str ""),
        ("lawOfficialTitle", Json.str ""),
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
  let metaAll := nonSupItems ++ metaSup.toArray
  IO.FS.writeFile metaOutPath (Json.compress (Json.arr metaAll))

end RuleSandbox.BridgeMeta
