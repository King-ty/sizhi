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
  | optNat
  | structD (typeName : Name) (ctorName : Name) (fields : List (Name × TDesc))
  | prodD (a b : TDesc)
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

private def scalarParamJson (idx : Nat) (name typeLabel kind unit : String) : Json :=
  Json.mkObj [
    ("index", toJson idx), ("name", Json.str name),
    ("typeLabel", Json.str typeLabel), ("kind", Json.str kind), ("unit", Json.str unit)
  ]

private partial def paramFieldJson (fname : String) (d : TDesc) (ctx : String) : Json :=
  match d with
  | .nat => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Nat"), ("kind", Json.str "int"), ("unit", Json.str (inferUnit fname "Nat" ctx))]
  | .int => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Int"), ("kind", Json.str "int"), ("unit", Json.str (inferUnit fname "Int" ctx))]
  | .bool => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Bool"), ("kind", Json.str "bool"), ("unit", Json.str "none")]
  | .tri => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "FactStatus"), ("kind", Json.str "tri"), ("unit", Json.str "none")]
  | .optNat => Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "Option Nat"), ("kind", Json.str "option-int"), ("unit", Json.str (inferUnit fname "Option Nat" ctx))]
  | .structD _ _ fs =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "struct"), ("kind", Json.str "struct"), ("unit", Json.str "none"), ("fields", Json.arr (fs.toArray.map (fun p => paramFieldJson p.1.toString p.2 ctx)))]
  | .prodD _ _ =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "other"), ("kind", Json.str "other"), ("unit", Json.str "none")]

private def paramSpecJson (d : TDesc) (idx : Nat) (ctx : String) : Json :=
  match d with
  | .nat => scalarParamJson idx ("p" ++ toString idx) "Nat" "int" (inferUnit ("p" ++ toString idx) "Nat" ctx)
  | .int => scalarParamJson idx ("p" ++ toString idx) "Int" "int" (inferUnit ("p" ++ toString idx) "Int" ctx)
  | .bool => scalarParamJson idx ("p" ++ toString idx) "Bool" "bool" "none"
  | .tri => scalarParamJson idx ("p" ++ toString idx) "FactStatus" "tri" "none"
  | .optNat => scalarParamJson idx ("p" ++ toString idx) "Option Nat" "option-int" (inferUnit ("p" ++ toString idx) "Option Nat" ctx)
  | .structD _ _ fs =>
    let fieldsJson := fs.map (fun p => paramFieldJson p.1.toString p.2 ctx)
    Json.mkObj [
      ("index", toJson idx), ("name", Json.str ("p" ++ toString idx)),
      ("typeLabel", Json.str "struct"), ("kind", Json.str "struct"),
      ("unit", Json.str "none"), ("fields", Json.arr (fieldsJson.toArray))
    ]
  | .prodD _ _ => scalarParamJson idx ("p" ++ toString idx) "other" "other" "none"

private def resultSpecJson (d : TDesc) : Json :=
  match d with
  | .tri => Lean.Json.mkObj [("typeLabel", Json.str "FactStatus"), ("kind", Json.str "tri")]
  | .bool => Lean.Json.mkObj [("typeLabel", Json.str "Bool"), ("kind", Json.str "tri")]
  | .nat => Lean.Json.mkObj [("typeLabel", Json.str "Nat"), ("kind", Json.str "other")]
  | .int => Lean.Json.mkObj [("typeLabel", Json.str "Int"), ("kind", Json.str "other")]
  | .optNat => Lean.Json.mkObj [("typeLabel", Json.str "Option Nat"), ("kind", Json.str "other")]
  | .prodD _ _ => Lean.Json.mkObj [("typeLabel", Json.str "Prod"), ("kind", Json.str "tuple-tri")]
  | .structD _ _ fs =>
    Lean.Json.mkObj [("typeLabel", Json.str "struct"), ("kind", Json.str "struct"), ("fields", Json.arr (fs.toArray.map (fun p => Json.str p.1.toString)))]

private partial def leanTypeStr : TDesc → String
  | .nat => "Nat"
  | .int => "Int"
  | .bool => "Bool"
  | .tri => "CnLaw.Organization.FactStatus"
  | .optNat => "Option Nat"
  | .structD n _ _ => n.toString
  | .prodD a b => "(Prod (" ++ leanTypeStr a ++ ") (" ++ leanTypeStr b ++ "))"

private partial def isParamSupported : TDesc → Bool
  | .nat | .int | .bool | .tri | .optNat => true
  | .structD _ _ fs => fs.all (fun p => isParamSupported p.2)
  | .prodD _ _ => false

private partial def isResultSupported : TDesc → Bool
  | .nat | .int | .bool | .tri | .optNat => true
  | .prodD a b => isResultSupported a && isResultSupported b
  | .structD _ _ fs => fs.all (fun p => isResultSupported p.2)

private def stripForalls (ty : Expr) : Expr :=
  match ty with
  | .forallE _ _ b _ => stripForalls b
  | _ => ty

private partial def describeType (fuel : Nat) (ty : Expr) : MetaM (Except String TDesc) := do
  match fuel with
  | 0 => return .error "类型嵌套过深"
  | fuel + 1 =>
    let ty ← whnf ty
    match ty.getAppFn with
    | .const n _ =>
      let args := ty.getAppArgs
      if n == ``Nat then return .ok .nat
      if n == ``Int then return .ok .int
      if n == ``Bool then return .ok .bool
      if n.toString == "CnLaw.Organization.FactStatus" then return .ok .tri
      if n == ``Option && args.size == 1 then
        let inner ← describeType fuel args[0]!
        match inner with
        | .ok .nat => return .ok .optNat
        | _ => return .error "不支持的 Option 内层类型"
      let env ← getEnv
      match getStructureInfo? env n with
      | none => return .error ("非结构体类型: " ++ n.toString)
      | some info =>
        let some ci := env.find? n | return .error ("找不到类型定义: " ++ n.toString)
        let .inductInfo ind := ci | return .error ("不是归纳类型: " ++ n.toString)
        match ind.ctors with
        | [ctor] =>
          let mut fields : List (Name × TDesc) := []
          for fnName in info.fieldNames do
            let acc := n ++ fnName
            let some accCi := env.find? acc | return .error ("缺少字段访问器: " ++ acc.toString)
            let ft := stripForalls accCi.type
            if ft.hasLooseBVars then return .error ("字段含松散变量: " ++ fnName.toString)
            let sub ← describeType fuel ft
            match sub with
            | .error e => return .error ("字段 " ++ fnName.toString ++ ": " ++ e)
            | .ok d => fields := fields ++ [(fnName, d)]
          return .ok (.structD n ctor fields)
        | _ => return .error ("非单构造器结构: " ++ n.toString)
    | _ => return .error "复杂类型表达式"

private partial def collectPiArgs (fuel : Nat) (ty : Expr) : MetaM (Except String (List Expr × Expr)) := do
  match fuel with
  | 0 => return .error "参数层数过多"
  | fuel + 1 =>
    let ty ← whnf ty
    match ty with
    | .forallE _ d b _ =>
      if b.hasLooseBVars then return .error "含依赖参数类型"
      let rest ← collectPiArgs fuel b
      match rest with
      | .error e => return .error e
      | .ok (ds, out) => return .ok (d :: ds, out)
    | _ => return .ok ([], ty)

private partial def collectStructs (t : TDesc) (acc : List (String × TDesc)) : List (String × TDesc) :=
  match t with
  | .structD typeName ctor fs =>
    let nameStr := typeName.toString
    let afterChildren := fs.foldl (fun a p => collectStructs p.2 a) acc
    if afterChildren.any (fun x => x.1 == nameStr) then afterChildren
    else afterChildren ++ [(nameStr, .structD typeName ctor fs)]
  | _ => acc

private def structIdxIn (key : String) (table : List (String × TDesc)) : Nat :=
  match table with
  | [] => 0
  | h :: tl => if h.1 == key then 0 else 1 + structIdxIn key tl

private def genParseRef (t : TDesc) (j : String) (table : List (String × TDesc)) : String :=
  match t with
  | .nat => s!"RuleSandbox.Bridge.parseNat ({j})"
  | .int => s!"RuleSandbox.Bridge.parseInt ({j})"
  | .bool => s!"RuleSandbox.Bridge.parseBool ({j})"
  | .tri => s!"RuleSandbox.Bridge.parseTri ({j})"
  | .optNat => s!"RuleSandbox.Bridge.parseOptNat ({j})"
  | .structD typeName _ _ => s!"parseStruct_{structIdxIn typeName.toString table} ({j})"
  | .prodD _ _ => s!"RuleSandbox.Bridge.parseOptNat ({j})"

private def genStructParsers (table : List (String × TDesc)) : String :=
  let defs := table.mapIdx (fun idx item =>
    match item.2 with
    | .structD _ ctor fs =>
      let lines : List String :=
        ["def parseStruct_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ leanTypeStr item.2 ++ " := do"] ++
        (List.range fs.length).flatMap (fun i =>
          let p := fs.getD i (Name.mkStr1 "x", .nat)
          [s!"  let j{i} ← RuleSandbox.Bridge.objField j \"{p.1.toString}\"",
           s!"  let v{i} ← {genParseRef p.2 ("(j" ++ toString i ++ ")") table}"])
      let varNames := String.intercalate " " ((List.range fs.length).map (fun i => s!"v{i}"))
      String.intercalate "\n" (lines ++ [s!"  pure ({ctor} {varNames})", ""])
    | _ => "")
  String.intercalate "\n" defs

private partial def genSerExpr : TDesc → String → String
  | .nat, v => s!"RuleSandbox.Bridge.serNat ({v})"
  | .int, v => s!"RuleSandbox.Bridge.serInt ({v})"
  | .bool, v => s!"RuleSandbox.Bridge.serBool ({v})"
  | .tri, v => s!"RuleSandbox.Bridge.serTri ({v})"
  | .optNat, v => s!"RuleSandbox.Bridge.serOptNat ({v})"
  | .structD typeName _ fs, v =>
    let pairs := fs.map (fun p =>
      let accessor := (typeName ++ p.1).toString
      let valStr := genSerExpr p.2 s!"({accessor} ({v}))"
      s!"(\"{p.1.toString}\", {valStr})")
    "RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " pairs ++ "]"
  | .prodD a b, v =>
    let sa := genSerExpr a s!"(({v}).1)"
    let sb := genSerExpr b s!"(({v}).2)"
    s!"RuleSandbox.BJson.Val.arr #[{sa}, {sb}]"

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
    ("externalFacts", Json.str (String.intercalate "；" m.reading.externalFacts))
  ])

private structure ModelEntry where
  name : Name
  modelId : String
  index : Nat
  paramDescs : List TDesc
  outDesc : TDesc

private def generateWrappersSource (mods : List String) (entries : List ModelEntry) (cliTail : String) : String :=
  let importLines := String.intercalate "\n" (["import BJson", "import BridgeRuntime"] ++ (mods.map (fun m => "import " ++ m)))
  let structTable := entries.foldl (fun acc e =>
    let afterP := e.paramDescs.foldl (fun a t => collectStructs t a) acc
    collectStructs e.outDesc afterP) []
  let structDefs := genStructParsers structTable
  let runDefs := entries.map (fun e =>
    let nParams := e.paramDescs.length
    let patVars := String.intercalate ", " ((List.range nParams).map (fun i => s!"a{i}"))
    let header := [
      s!"def run_{e.index} (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=",
      "  match args with",
      s!"  | #[{patVars}] => do"
    ]
    let letLines := e.paramDescs.mapIdx (fun i d => s!"      let v{i} ← {genParseRef d s!"(a{i})" structTable}")
    let varsApplied := String.intercalate " " ((List.range nParams).map (fun i => s!"v{i}"))
    let callExpr := s!"(({e.name}).expected {varsApplied})"
    let serExpr := genSerExpr e.outDesc "rVal"
    let tail := [
      s!"      let rVal := {callExpr}",
      s!"      pure ({serExpr})",
      "  | _ => .error \"参数个数不符\"",
      ""
    ]
    String.intercalate "\n" (header ++ letLines ++ tail))
  let branches := entries.map (fun e => s!"  | \"{e.modelId}\" => run_{e.index} args")
  let dispatchFn := String.intercalate "\n" ([
    "def dispatchById (id : String) (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=",
    "  match id with"
  ] ++ branches ++ [
    "  | _ => .error (\"未知模型 ID: \" ++ id)",
    "",
    ""
  ])
  importLines ++ "\n\nopen RuleSandbox.BJson\n\n" ++ structDefs ++ "\n" ++ String.intercalate "\n" runDefs ++ "\n" ++ dispatchFn ++ cliTail

private def fieldHintContext (quote conclusion extFacts : String) : String :=
  quote ++ " " ++ conclusion ++ " " ++ extFacts

private unsafe def runExtractImpl (modNames : List String) (modelsOutPath : String) (genLeanOutPath : String) (cliTailPath : String) : TermElabM Unit := do
  let env ← getEnv
  let cliTail ← IO.FS.readFile cliTailPath
  let mut consts : Array (Name × ConstantInfo × String) := #[]
  for (n, ci) in env.constants.toList do
    if !ci.isDefinition then continue
    let some midx := env.getModuleIdxFor? n | continue
    let mname := (env.header.moduleNames[midx.toNat]!).toString
    if !modNames.contains mname then continue
    match ci.type.getAppFn with
    | .const h _ =>
      if h.toString == "CnLaw.LegalModel" then
        consts := consts.push (n, ci, mname)
    | _ => pure ()

  let mut allMetaItems : Array Json := #[]
  let mut supportedEntries : List ModelEntry := []
  let mut usedMods : List String := []
  let mut nextIdx := 0

  for (n, ci, mname) in consts do
    let metaExpr ← mkAppM `RuleSandbox.BridgeMeta.metaJsonOfModel #[mkConst n]
    let metaRes ← Lean.Meta.evalExpr String (mkConst ``String) metaExpr
    let metaParsed := match Lean.Json.parse metaRes with | .ok j => j | .error _ => Json.mkObj []
    let (lawId, edition, article, paragraph, quote, conclusion, scopeNote, extFacts) :=
      match metaParsed with
      | .obj o =>
        let gs := fun k => match o.get? k with | some (.str s) => s | _ => ""
        (gs "lawId", gs "edition", gs "article", gs "paragraph", gs "quote", gs "conclusion", gs "scopeNote", gs "externalFacts")
      | _ => ("", "", "", "", "", "", "", "")
    let ctxText := fieldHintContext quote conclusion extFacts
    let mut supported := false
    let mut paramDescs : List TDesc := []
    let mut outDesc : TDesc := .tri
    let mut reason := ""
    let mut paramsJson := Json.arr #[]
    let mut resultJson := Lean.Json.mkObj []

    match ci.type.getAppArgs with
    | #[alphaExpr] =>
      match ← collectPiArgs 16 alphaExpr with
      | .error e => reason := e
      | .ok (argTys, outTy) =>
        if argTys.isEmpty then
          reason := "无显式输入参数"
        else if argTys.length > 8 then
          reason := "参数过多"
        else
          let mut ds : List TDesc := []
          let mut okAll := true
          for aty in argTys do
            if okAll then
              let d ← describeType 6 aty
              match d with
              | .error e =>
                okAll := false
                reason := e
              | .ok desc =>
                if isParamSupported desc then
                  ds := ds ++ [desc]
                else
                  okAll := false
                  reason := "参数类型不在支持子集"
          if okAll then
            let od ← describeType 6 outTy
            match od with
            | .error e => reason := e
            | .ok outD =>
              if isResultSupported outD then
                supported := true
                paramDescs := ds
                outDesc := outD
                paramsJson := Json.arr ((ds.mapIdx (fun i d => paramSpecJson d i ctxText)).toArray)
                resultJson := resultSpecJson outD
              else
                reason := "输出类型不在支持子集"
    | _ => reason := "非标准 LegalModel 类型参数"

    if supported then
      supportedEntries := supportedEntries ++ [{ name := n, modelId := n.toString, index := nextIdx, paramDescs := paramDescs, outDesc := outDesc }]
      if !usedMods.contains mname then usedMods := usedMods ++ [mname]
      allMetaItems := allMetaItems.push (Lean.Json.mkObj [
        ("index", toJson nextIdx),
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
      ])
      nextIdx := nextIdx + 1
    else
      allMetaItems := allMetaItems.push (Lean.Json.mkObj [
        ("id", Json.str n.toString),
        ("module", Json.str mname),
        ("typeSupported", Json.bool false),
        ("skipReason", Json.str reason)
      ])

  IO.FS.writeFile modelsOutPath (Json.compress (Json.arr allMetaItems))
  IO.FS.writeFile genLeanOutPath (generateWrappersSource usedMods supportedEntries cliTail)
  IO.println s!"BRIDGE_META supported={supportedEntries.length} totalCandidates={allMetaItems.size}"

unsafe def runExtraction (modNames : List String) (modelsOutPath : String) (genLeanOutPath : String) (cliTailPath : String) : TermElabM Unit :=
  runExtractImpl modNames modelsOutPath genLeanOutPath cliTailPath

end RuleSandbox.BridgeMeta
