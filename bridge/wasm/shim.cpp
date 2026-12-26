// C ABI entry points exposed to browser WASM callers (bridge_models.mjs).
// Pure glue code owned by rule-sandbox; links against Lean runtime and generated bridge C.

#include <lean/lean.h>
#include <stdlib.h>
#include <string.h>

extern "C" void lean_initialize_runtime_module(void);
extern "C" void lean_initialize(void) { lean_initialize_runtime_module(); }

#define SIZHI_CONCAT_INNER(a, b) a##b
#define SIZHI_CONCAT(a, b) SIZHI_CONCAT_INNER(a, b)

#ifndef BRIDGE_INIT_SYMBOL
#define BRIDGE_INIT_SYMBOL initialize_bridge__build_GeneratedWrappers
#endif

extern "C" {
lean_object* bridge_eval_json(lean_object*, lean_object*);
lean_object* logic_eval_json(lean_object*, lean_object*);
lean_object* BRIDGE_INIT_SYMBOL(uint8_t);

// Elaborator-only Lean initializers referenced by module import tables but never executed at runtime.
static lean_object* init_lean_stub(void) {
  return lean_io_result_mk_ok(lean_box(0));
}
lean_object* initialize_Lean_AddDecl(uint8_t b) { (void)b; return init_lean_stub(); }
lean_object* initialize_Lean_Attributes(uint8_t b) { (void)b; return init_lean_stub(); }
lean_object* initialize_Lean_Meta_AppBuilder(uint8_t b) { (void)b; return init_lean_stub(); }
lean_object* initialize_Lean_ResolveName(uint8_t b) { (void)b; return init_lean_stub(); }
lean_object* initialize_CnLaw_CnLaw_Kernel_LegalModel_Attributes(uint8_t b) { (void)b; return init_lean_stub(); }

static int g_done = 0;
int bridge_init_c(void) {
  if (g_done) return 1;
  lean_initialize_runtime_module();
  lean_object* res = BRIDGE_INIT_SYMBOL(1);
  lean_io_mark_end_initialization();
  if (lean_io_result_is_ok(res)) {
    lean_dec_ref(res);
    g_done = 1;
    return 1;
  }
  lean_dec_ref(res);
  return 0;
}

void bridge_free_c(void* p) { free(p); }

char* bridge_call_c(const char* id, const char* args) {
  if (!g_done) bridge_init_c();
  lean_object* lid = lean_mk_string(id);
  lean_object* largs = lean_mk_string(args);
  lean_object* out = bridge_eval_json(lid, largs);
  size_t n = lean_string_size(out);
  const char* s = lean_string_cstr(out);
  char* buf = (char*)malloc(n + 1);
  if (!buf) return NULL;
  memcpy(buf, s, n);
  buf[n] = '\0';
  lean_dec_ref(out);
  return buf;
}

char* logic_eval_c(const char* logicJson, const char* resultsJson) {
  if (!g_done) bridge_init_c();
  lean_object* ll = lean_mk_string(logicJson);
  lean_object* lr = lean_mk_string(resultsJson);
  lean_object* out = logic_eval_json(ll, lr);
  size_t n = lean_string_size(out);
  const char* s = lean_string_cstr(out);
  char* buf = (char*)malloc(n + 1);
  if (!buf) return NULL;
  memcpy(buf, s, n);
  buf[n] = '\0';
  lean_dec_ref(out);
  return buf;
}
}
