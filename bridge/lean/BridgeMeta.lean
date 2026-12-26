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
  | structD (typeName : Name) (ctorName : Name) (fields : List (Name × TDesc))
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

private partial def leanTypeStr : TDesc → String
  | .nat => "Nat"
  | .int => "Int"
  | .bool => "Bool"
  | .tri => "CnLaw.Organization.FactStatus"
  | .stringD => "String"
  | .optD t => "(Option " ++ leanTypeStr t ++ ")"
  | .listD t => "(List " ++ leanTypeStr t ++ ")"
  | .prodD a b => "(Prod " ++ leanTypeStr a ++ " " ++ leanTypeStr b ++ ")"
  | .structD n _ _ => n.toString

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
  | .structD _ _ fs =>
    Lean.Json.mkObj [("name", Json.str fname), ("typeLabel", Json.str "struct"), ("kind", Json.str "struct"), ("unit", Json.str "none"), ("fields", Json.arr (fs.toArray.map (fun p => paramFieldJson p.1.toString p.2 ctx)))]

private def paramSpecJson (d : TDesc) (idx : Nat) (ctx factHint : String) : Json :=
  let base := paramFieldJson ("p" ++ toString idx) d ctx
  let baseWithIdx := match base with
    | .obj fields => Lean.Json.mkObj (("index", toJson idx) :: fields.toList)
    | other => other
  if factHint.isEmpty then baseWithIdx
  else match baseWithIdx with
    | .obj fields => Lean.Json.mkObj (("factHint", Json.str factHint) :: fields.toList)
    | other => other

private def resultSpecJson (d : TDesc) : Json :=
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
  | .structD _ _ fs =>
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

def escapeNameForSource (n : Name) : String :=
  let segEscape (s : String) : String :=
    if s.isEmpty then s
    else
      let c0 := s.toList.head!
      if c0.isDigit then "«" ++ s ++ "»" else s
  let parts := n.components.map (fun c => match c with | .str _ s => segEscape s | .num _ i => "«" ++ toString i ++ "»" | .anonymous => "_")
  String.intercalate "." parts

private partial def describeType (fuel : Nat) (ty : Expr) : MetaM (Except String TDesc) := do
  if ty.hasLooseBVars then return .error "类型含松散变量"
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
      if n == ``String then return .ok .stringD
      if n.toString == "CnLaw.Organization.FactStatus" then return .ok .tri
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
      if !args.isEmpty then return .error ("暂不支持带类型参数的复合类型: " ++ n.toString)
      let env ← getEnv
      match getStructureInfo? env n with
      | none => return .error ("非支持类型（非基础类型/非结构体）: " ++ n.toString)
      | some info =>
        let some ci := env.find? n | return .error ("找不到类型定义: " ++ n.toString)
        let .inductInfo ind := ci | return .error ("不是归纳类型: " ++ n.toString)
        match ind.ctors with
        | [ctor] =>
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
          return .ok (.structD n ctor fields)
        | _ => return .error ("非单构造器结构: " ++ n.toString)
    | _ => return .error "复杂类型表达式"

private partial def collectExplicitPiArgs (fuel : Nat) (ty : Expr) : MetaM (Except String (List Expr × Expr)) := do
  match fuel with
  | 0 => return .error "参数层数过多"
  | fuel + 1 =>
    let ty ← whnf ty
    match ty with
    | .forallE _ d b bi =>
      if b.hasLooseBVars then return .error "含依赖参数类型"
      let rest ← collectExplicitPiArgs fuel b
      match rest with
      | .error e => return .error e
      | .ok (ds, out) =>
        if bi == BinderInfo.default then return .ok (d :: ds, out)
        else return .ok (ds, out)
    | _ => return .ok ([], ty)

private partial def collectStructs (t : TDesc) (acc : List (String × TDesc)) : List (String × TDesc) :=
  match t with
  | .structD typeName ctor fs =>
    let nameStr := typeName.toString
    let afterChildren := fs.foldl (fun a p => collectStructs p.2 a) acc
    if afterChildren.any (fun x => x.1 == nameStr) then afterChildren
    else afterChildren ++ [(nameStr, .structD typeName ctor fs)]
  | .optD inner | .listD inner => collectStructs inner acc
  | .prodD a b => collectStructs b (collectStructs a acc)
  | _ => acc

private def structIdxIn (key : String) (table : List (String × TDesc)) : Nat :=
  match table with
  | [] => 0
  | h :: tl => if h.1 == key then 0 else 1 + structIdxIn key tl

private partial def genParseFnRef (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .nat => "RuleSandbox.Bridge.parseNat"
  | .int => "RuleSandbox.Bridge.parseInt"
  | .bool => "RuleSandbox.Bridge.parseBool"
  | .tri => "RuleSandbox.Bridge.parseTri"
  | .stringD => "RuleSandbox.Bridge.parseString"
  | .optD inner => s!"(RuleSandbox.Bridge.parseOpt {genParseFnRef inner table})"
  | .listD inner => s!"(RuleSandbox.Bridge.parseList {genParseFnRef inner table})"
  | .prodD a b => s!"(RuleSandbox.Bridge.parseProd {genParseFnRef a table} {genParseFnRef b table})"
  | .structD typeName _ _ => s!"(parseStruct_{structIdxIn typeName.toString table})"

private partial def genSerFnRef (t : TDesc) (table : List (String × TDesc)) : String :=
  match t with
  | .nat => "RuleSandbox.Bridge.serNat"
  | .int => "RuleSandbox.Bridge.serInt"
  | .bool => "RuleSandbox.Bridge.serBool"
  | .tri => "RuleSandbox.Bridge.serTri"
  | .stringD => "RuleSandbox.Bridge.serString"
  | .optD inner => s!"(RuleSandbox.Bridge.serOpt {genSerFnRef inner table})"
  | .listD inner => s!"(RuleSandbox.Bridge.serList {genSerFnRef inner table})"
  | .prodD a b => s!"(RuleSandbox.Bridge.serProd {genSerFnRef a table} {genSerFnRef b table})"
  | .structD typeName _ _ => s!"(serStruct_{structIdxIn typeName.toString table})"

private def genStructCode (table : List (String × TDesc)) : String :=
  let defs := table.mapIdx (fun idx item =>
    match item.2 with
    | .structD stName ctor fs =>
      let tyStr := escapeNameForSource stName
      let pLines : List String :=
        ["private def parseStruct_" ++ toString idx ++ " (j : RuleSandbox.BJson.Val) : Except String " ++ tyStr ++ " := do"] ++
        (List.range fs.length).flatMap (fun i =>
          let p := fs.getD i (Name.mkStr1 "x", .nat)
          [s!"  let j{i} ← RuleSandbox.Bridge.objField j \"{p.1.toString}\"",
           s!"  let v{i} ← {genParseFnRef p.2 table} (j{i})"])
      let varNames := String.intercalate " " ((List.range fs.length).map (fun i => s!"v{i}"))
      let serFields := fs.map (fun p =>
        let accessor := escapeNameForSource (stName ++ p.1)
        "(\"" ++ p.1.toString ++ "\", " ++ genSerFnRef p.2 table ++ " (" ++ accessor ++ " (v)))")
      let serDef := "private def serStruct_" ++ toString idx ++ " (v : " ++ tyStr ++ ") : RuleSandbox.BJson.Val :=\n  RuleSandbox.BJson.Val.obj [" ++ String.intercalate ", " serFields ++ "]\n"
      String.intercalate "\n" (pLines ++ [s!"  pure ({escapeNameForSource ctor} {varNames})", ""] ++ [serDef])
    | _ => "")
  String.intercalate "\n" defs

private structure ModelEntry where
  name : Name
  modelId : String
  modName : String
  index : Nat
  paramDescs : List TDesc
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
  let importLines := String.intercalate "\n" (["import BJson", "import BridgeRuntime"] ++ (usedMods.map (fun m => "import " ++ m)))
  let structTable := entries.foldl (fun acc e =>
    let afterP := e.paramDescs.foldl (fun a t => collectStructs t a) acc
    collectStructs e.outDesc afterP) []
  let structDefs := genStructCode structTable
  let runDefs := entries.map (fun e =>
    let n := e.paramDescs.length
    let letLines := e.paramDescs.mapIdx (fun i d =>
      s!"    let v{i} ← {genParseFnRef d structTable} (args[{toString i}]!)")
    let letLinesClean := letLines.map (fun l => l)
    let varsApplied := String.intercalate " " ((List.range n).map (fun i => s!"v{i}"))
    let refStr := escapeNameForSource e.name
    let callExpr := if n == 0 then s!"({refStr}).expected" else s!"(({refStr}).expected {varsApplied})"
    let serExpr := s!"{genSerFnRef e.outDesc structTable} rVal"
    let body := [
      s!"def run_{e.index} (args : Array RuleSandbox.BJson.Val) : Except String RuleSandbox.BJson.Val :=",
      s!"  if args.size != {toString n} then .error (\"参数个数应为 {toString n}，实收 \" ++ toString args.size)",
      "  else do"
    ] ++ letLinesClean ++ [
      s!"    let rVal := {callExpr}",
      s!"    pure ({serExpr})",
      ""
    ]
    String.intercalate "\n" body)
  importLines ++ "\n\nnamespace " ++ nsName ++ "\n\nopen RuleSandbox.BJson\n\n" ++ structDefs ++ "\n" ++ String.intercalate "\n" runDefs ++ "\nend " ++ nsName ++ "\n"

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
  let mut paramDescs : List TDesc := []
  let mut outDesc : TDesc := .tri
  let mut isOk := false

  match ci.type.getAppArgs with
  | #[alphaExpr] =>
    match ← collectExplicitPiArgs 20 alphaExpr with
    | .error e => reason := e
    | .ok (argTys, outTy) =>
      if argTys.length > 12 then
        reason := "显式参数过多（>12）"
      else
        let mut ds : List TDesc := []
        let mut okAll := true
        for aty in argTys do
          if okAll then
            let d ← describeType 8 aty
            match d with
            | .error e =>
              okAll := false
              reason := e
            | .ok desc => ds := ds ++ [desc]
        if okAll then
          let od ← describeType 8 outTy
          match od with
          | .error e => reason := e
          | .ok outD =>
            isOk := true
            paramDescs := ds
            outDesc := outD
            let pj := ds.mapIdx (fun i d =>
              let hint := if extArr.size == ds.length then (match extArr[i]? with | some (.str s) => s | _ => "") else ""
              paramSpecJson d i ctxText hint)
            paramsJson := Json.arr pj.toArray
            resultJson := resultSpecJson outD
  | _ => reason := "非标准 LegalModel 类型参数"

  if isOk then
    let entry : ModelEntry := { name := n, modelId := n.toString, modName := mname, index := 0, paramDescs := paramDescs, outDesc := outDesc }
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
      ("edition", Json.str edition),
      ("article", Json.str article),
      ("typeSupported", Json.bool false),
      ("skipReason", Json.str reason)
    ], none)

private unsafe def runExtractImpl (modNames : List String) (metaOutPath : String) (wrapperOutDir : String) (batchTag : String) : TermElabM Unit := do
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

end RuleSandbox.BridgeMeta
