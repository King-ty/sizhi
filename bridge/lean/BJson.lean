namespace RuleSandbox.BJson

/-- Self-contained JSON value using only Lean prelude (so runtime bridge avoids `import Lean`). -/
inductive Val where
  | null
  | bool (b : Bool)
  | num (n : Int)
  | str (s : String)
  | arr (xs : Array Val)
  | obj (fields : List (String × Val))
  deriving Repr, Inhabited

partial def escapeChars (cs : List Char) : List Char :=
  match cs with
  | [] => []
  | c :: tl =>
    let esc := if c == '"' then ['\\', '"']
      else if c == '\\' then ['\\', '\\']
      else if c == '\n' then ['\\', 'n']
      else if c == '\r' then ['\\', 'r']
      else if c == '\t' then ['\\', 't']
      else if c.toNat < 32 then
        let hex := "0123456789abcdef".toList
        ['\\', 'u', '0', '0', hex[c.toNat / 16]!, hex[c.toNat % 16]!]
      else [c]
    esc ++ escapeChars tl

partial def intercalateChars (l : List (List Char)) : List Char :=
  match l with
  | [] => []
  | [x] => x
  | x :: tl => x ++ [','] ++ intercalateChars tl

partial def renderChars (v : Val) : List Char :=
  match v with
  | .null => ['n', 'u', 'l', 'l']
  | .bool true => ['t', 'r', 'u', 'e']
  | .bool false => ['f', 'a', 'l', 's', 'e']
  | .num n => (toString n).toList
  | .str s => ['"'] ++ escapeChars s.toList ++ ['"']
  | .arr xs =>
    ['['] ++ intercalateChars (xs.toList.map renderChars) ++ [']']
  | .obj fs =>
    let inner := fs.map (fun p => renderChars (.str p.1) ++ [':'] ++ renderChars p.2)
    ['{'] ++ intercalateChars inner ++ ['}']

def toStr (v : Val) : String := String.ofList (renderChars v)

private def isWs (c : Char) : Bool :=
  c == ' ' || c == '\n' || c == '\t' || c == '\r'

partial def skipWs (cs : List Char) : List Char :=
  match cs with
  | c :: tl => if isWs c then skipWs tl else cs
  | [] => []

partial def hexVal4 (ds : List Char) : Option Nat :=
  let val1 : Char → Option Nat := fun c =>
    if c >= '0' && c <= '9' then some (c.toNat - '0'.toNat)
    else if c >= 'a' && c <= 'f' then some (10 + c.toNat - 'a'.toNat)
    else if c >= 'A' && c <= 'F' then some (10 + c.toNat - 'A'.toNat)
    else none
  match ds with
  | [a, b, c, d] =>
    match val1 a, val1 b, val1 c, val1 d with
    | some x1, some x2, some x3, some x4 => some (x1 * 4096 + x2 * 256 + x3 * 16 + x4)
    | _, _, _, _ => none
  | _ => none

partial def parseStringChars (cs : List Char) (acc : List Char) : Except String (String × List Char) :=
  match cs with
  | [] => .error "字符串未闭合"
  | c :: tl =>
    if c == '"' then
      .ok (String.ofList acc.reverse, tl)
    else if c == '\\' then
      match tl with
      | [] => .error "转义末尾缺字符"
      | e :: tl2 =>
        if e == '"' then parseStringChars tl2 ('"' :: acc)
        else if e == '\\' then parseStringChars tl2 ('\\' :: acc)
        else if e == '/' then parseStringChars tl2 ('/' :: acc)
        else if e == 'n' then parseStringChars tl2 ('\n' :: acc)
        else if e == 'r' then parseStringChars tl2 ('\r' :: acc)
        else if e == 't' then parseStringChars tl2 ('\t' :: acc)
        else if e == 'b' then parseStringChars tl2 ('\x08' :: acc)
        else if e == 'f' then parseStringChars tl2 ('\x0c' :: acc)
        else if e == 'u' then
          match hexVal4 (tl2.take 4) with
          | some n =>
            if n >= 0xd800 && n <= 0xdbff then
              match tl2.drop 4 with
              | '\\' :: 'u' :: rest =>
                match hexVal4 (rest.take 4) with
                | some low =>
                  if low >= 0xdc00 && low <= 0xdfff then
                    let cp := 0x10000 + (n - 0xd800) * 0x400 + (low - 0xdc00)
                    parseStringChars (rest.drop 4) (Char.ofNat cp :: acc)
                  else .error "无效的 Unicode 代理对"
                | none => .error "无效的 Unicode 代理对"
              | _ => .error "缺少 Unicode 低代理项"
            else if n >= 0xdc00 && n <= 0xdfff then .error "孤立的 Unicode 低代理项"
            else parseStringChars (tl2.drop 4) (Char.ofNat n :: acc)
          | none => .error "\\u 后非 4 位十六进制"
        else .error ("不支持的转义字符: " ++ String.ofList [e])
    else
      parseStringChars tl (c :: acc)

partial def parseStringVal (cs : List Char) : Except String (Val × List Char) :=
  match cs with
  | '"' :: tl =>
    match parseStringChars tl [] with
    | .ok (s, rest) => .ok (.str s, rest)
    | .error e => .error e
  | _ => .error "期望字符串"

partial def parseNumVal (cs : List Char) : Except String (Val × List Char) :=
  let neg := match cs with | '-' :: _ => true | _ => false
  let afterSign := if neg then cs.drop 1 else cs
  let digits := afterSign.takeWhile (fun c => c >= '0' && c <= '9')
  if digits.isEmpty then .error "非法数字"
  else
    let n : Int := digits.foldl (fun acc c => acc * 10 + Int.ofNat (c.toNat - '0'.toNat)) 0
    let signed := if neg then -n else n
    let rest := afterSign.drop digits.length
    match skipWs rest with
    | '.' :: _ => .error "暂不支持浮点数字面量（本桥接只接受整数参数）"
    | 'e' :: _ | 'E' :: _ => .error "暂不支持科学计数法字面量"
    | _ => .ok (.num signed, rest)

private abbrev JsonPath := List (String ⊕ Nat)

private def keySegment (key : String) : String :=
  match key.toList with
  | c :: cs =>
    if (c.isAlpha || c == '_') && cs.all (fun x => x.isAlphanum || x == '_') then "." ++ key
    else "[" ++ toStr (.str key) ++ "]"
  | [] => "[\"\"]"

private def renderPath (path : JsonPath) : String :=
  "$" ++ String.join (path.reverse.map fun
    | .inl key => keySegment key
    | .inr i => "[" ++ toString i ++ "]")

private def repeatedKey : List String → Option String
  | a :: b :: rest => if a == b then some a else repeatedKey (b :: rest)
  | _ => none

/-- Check decoded keys per object without changing field order or scanning all prior keys per entry. -/
private def finishObject (path : JsonPath) (acc : List (String × Val)) (rest : List Char) :
    Except String (Val × List Char) :=
  match repeatedKey ((acc.map Prod.fst).mergeSort) with
  | some key => .error ("JSON 字段 " ++ renderPath (.inl key :: path) ++ " 重复赋值，请只保留一个值。")
  | none => .ok (.obj acc.reverse, rest)

mutual
  partial def parseValue (cs : List Char) (path : JsonPath) : Except String (Val × List Char) :=
    let cs1 := skipWs cs
    if cs1.isEmpty then .error "输入为空"
    else
      let h := cs1.head!
      let tl := cs1.tail
      if h == '"' then parseStringVal cs1
      else if h == '{' then parseObjItems tl [] path
      else if h == '[' then parseArrayRest tl [] path 0
      else if h == 't' && tl.take 3 == ['r', 'u', 'e'] then .ok (.bool true, tl.drop 3)
      else if h == 'f' && tl.take 4 == ['a', 'l', 's', 'e'] then .ok (.bool false, tl.drop 4)
      else if h == 'n' && tl.take 3 == ['u', 'l', 'l'] then .ok (.null, tl.drop 3)
      else if h == '-' || (h >= '0' && h <= '9') then parseNumVal cs1
      else .error ("无法解析 JSON 起始字符: " ++ String.ofList [h])

  partial def parseArrayRest (cs : List Char) (acc : List Val) (path : JsonPath) (idx : Nat) : Except String (Val × List Char) := do
    let cs1 := skipWs cs
    if !cs1.isEmpty && cs1.head! == ']' then
      return (Val.arr acc.reverse.toArray, cs1.tail)
    else
      let (v, rest) ← parseValue cs1 (.inr idx :: path)
      let rest2 := skipWs rest
      if !rest2.isEmpty && rest2.head! == ',' then
        parseArrayRest (rest2.tail) (v :: acc) path (idx + 1)
      else if !rest2.isEmpty && rest2.head! == ']' then
        return (Val.arr (v :: acc).reverse.toArray, rest2.tail)
      else
        throw "数组缺少逗号或右括号"

  partial def parseObjItems (cs : List Char) (acc : List (String × Val)) (path : JsonPath) : Except String (Val × List Char) := do
    let cs1 := skipWs cs
    if !cs1.isEmpty && cs1.head! == '}' then
      finishObject path acc cs1.tail
    else
      let (keyVal, rest1) ← parseStringVal cs1
      let key := match keyVal with | .str s => s | _ => ""
      let rest2 := skipWs rest1
      if rest2.isEmpty || rest2.head! != ':' then
        throw "对象键后缺少冒号"
      else
        let (v, rest3) ← parseValue (rest2.tail) (.inl key :: path)
        let rest4 := skipWs rest3
        if !rest4.isEmpty && rest4.head! == ',' then
          parseObjItems (rest4.tail) ((key, v) :: acc) path
        else if !rest4.isEmpty && rest4.head! == '}' then
          finishObject path ((key, v) :: acc) rest4.tail
        else
          throw "对象缺少逗号或右花括号"
end

def parse (s : String) : Except String Val :=
  match parseValue s.toList [] with
  | .ok (v, rest) =>
    if (skipWs rest).isEmpty then .ok v
    else .error "JSON 末尾存在多余字符"
  | .error e => .error e

def getField (j : Val) (key : String) : Except String Val :=
  match j with
  | .obj fs =>
    match fs.find? (fun p => p.1 == key) with
    | some p => .ok p.2
    | none => .error ("JSON 缺少字段: " ++ key)
  | _ => .error ("参数不是 JSON 对象，无法读取字段 " ++ key)

def asArr (j : Val) : Except String (Array Val) :=
  match j with
  | .arr xs => .ok xs
  | _ => .error "期望 JSON 数组"

end RuleSandbox.BJson
