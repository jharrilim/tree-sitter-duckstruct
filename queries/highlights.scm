; Earlier patterns take precedence over later ones.

; Functions
;----------

(functionDeclaration
  name: (identifier) @function.method)

(traitMethod
  name: (identifier) @function.method)

(externFunction
  name: (identifier) @function.method)

(parameter
  (identifier) @variable.parameter)

(functionCall
  function: (expression
    (fieldAccess
      field: (identifier) @function.method)))

(functionCall
  function: (expression
    (identifier) @function))

; Types
;------

; `_` in a match case matches anything.
(matchPattern
  type: (namedType
    (identifier) @variable.builtin
    (#eq? @variable.builtin "_")))

(matchPattern
  name: (identifier) @local.definition)

(typedPattern
  name: (identifier) @local.definition)

((namedType
  (identifier) @type.builtin)
  (#match? @type.builtin "^(number|string|boolean|bytes|array|object|Map|Result|Option|Error)$"))

; The built-in Error trait, as a bound or in an impl.
((typeParameter
  bound: (identifier) @type.builtin)
  (#eq? @type.builtin "Error"))

((implDeclaration
  trait: (identifier) @type.builtin)
  (#eq? @type.builtin "Error"))

(namedType
  (identifier) @type)

(unionType
  "|" @operator)

(binaryExpression
  "|" @operator)

(matchLiteral
  "|" @operator)

(literalPattern
  "|" @operator)

(typeParameter
  name: (identifier) @type)

(typeParameter
  bound: (identifier) @type)

(typeParameters
  ["<" ">"] @punctuation.bracket)

(typeArguments
  ["<" ">"] @punctuation.bracket)

(structDeclaration
  name: (identifier) @type)

(enumDeclaration
  name: (identifier) @type)

(externType
  name: (identifier) @type)

(exportType
  name: (identifier) @type)

(enumVariant
  name: (identifier) @type)

(traitDeclaration
  name: (identifier) @type)

(implDeclaration
  trait: (identifier) @type)

(implDeclaration
  type: (identifier) @type)

; Fields
;-------

(structField
  name: (identifier) @variable.other.member)

(shapeField
  name: (identifier) @variable.other.member)

(namedArgument
  name: (identifier) @variable.parameter)

(objectLiteralEntry
  key: (identifier) @variable.other.member)

(shorthandField
  (identifier) @variable.other.member)

(fieldAccess
  field: (identifier) @variable.other.member)

(patternField
  key: (identifier) @variable.other.member)

; Definitions
;------------

(assignment
  pattern: (identifier) @local.definition)

(letElseStatement
  pattern: (identifier) @local.definition)

(objectPattern
  (identifier) @local.definition)

(arrayPattern
  (identifier) @local.definition)

(tuplePattern
  (identifier) @local.definition)

(restPattern
  (identifier) @local.definition)

(patternField
  pattern: (identifier) @local.definition)

(forExpression
  pattern: (identifier) @local.definition)

(foldParameters
  (identifier) @variable.parameter)

; Modules
;--------

(usePath
  (identifier) @namespace)

(root) @namespace

; Result::Ok, Option::None: the built-in enums.
((pathExpression
  .
  (identifier) @type.builtin)
  (#match? @type.builtin "^(Result|Option)$"))

(pathExpression
  (identifier) @namespace
  .
  "::")

; Literals
;---------

(boolean) @constant.builtin.boolean

(comment) @comment

(string) @string

(byteString) @string

(regex) @string.regexp

; The expression in `${ ... }` keeps its own highlighting.
(interpolation
  ["${" "}"] @punctuation.special)

((number) @constant.numeric.float
  (#match? @constant.numeric.float "^[0-9][0-9_]*(\\.|[eE][+-]?[0-9])"))

(number) @constant.numeric.integer

; Punctuation and operators
;--------------------------

[
  ";"
  ","
  "."
  ":"
  "::"
] @punctuation.delimiter

[
  "-"
  "+"
  "*"
  "/"
  "%"
  "&"
  "^"
  "~"
  "<<"
  ">>"
  ".."
  "..="
  "<"
  "<="
  "="
  "=="
  "!"
  "!="
  ">"
  ">="
  "&&"
  "||"
  "=>"
  "..."
  "?"
] @operator

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
  "|"
] @punctuation.bracket

; Keywords
;---------

[
  "f"
  "let"
  "struct"
  "opaque struct"
  "extern"
  "from"
  "export"
  "type"
  "unsafe"
  "as"
  "enum"
  "trait"
  "impl"
  "use"
  "is"
  "await"
  "sync"
  (visibility)
  (parameterMode)
] @keyword

[
  "if"
  "else"
  "for"
  "while"
  "with let"
  "test"
  "in"
  "where"
  "break"
  "guard"
  "match"
] @keyword.control
