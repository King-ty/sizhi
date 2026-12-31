#include <lean/lean.h>
#include "runtime/stackinfo.h"
#include "util/init_module.h"
#include "kernel/init_module.h"
#include "library/util.h"
#include "library/constants.h"
#include <string>

extern "C" void lean_initialize_runtime_module();
extern "C" void lean_initialize() { lean_initialize_runtime_module(); }
extern "C" lean_object* runtime_initialize_KernelHarness(uint8_t);
extern "C" lean_object* sizhi_extend(lean_object*, lean_object*, lean_object*);
extern "C" lean_object* sizhi_open(lean_object*, lean_object*);
extern "C" lean_object* sizhi_prove(lean_object*, lean_object*);

// One immutable environment per disposable Worker. A failed proof can never change it.
static lean_object* base = nullptr;
extern "C" int load_declarations(const char* data, const char* selection) {
  if (base) return 0;
  lean::save_stack_info();
  lean::initialize_util_module();
  auto init = runtime_initialize_KernelHarness(1);
  if (lean_io_result_is_error(init)) { lean_dec(init); return 0; }
  lean_dec(init);
  lean::initialize_kernel_module();
  lean::initialize_constants();
  lean::initialize_library_util();
  lean_io_mark_end_initialization();
  auto r = sizhi_open(lean_mk_string(data), lean_mk_string(selection));
  if (lean_io_result_is_error(r)) { lean_dec(r); return 0; }
  base = lean_io_result_get_value(r);
  lean_inc(base);
  lean_dec(r);
  return 1;
}

extern "C" int extend_declarations(const char* data, const char* selection) {
  if (!base) return 0;
  lean_inc(base);
  auto r = sizhi_extend(base, lean_mk_string(data), lean_mk_string(selection));
  if (lean_io_result_is_error(r)) { lean_dec(r); return 0; }
  lean_object* next = lean_io_result_get_value(r);
  lean_inc(next);
  lean_dec(r);
  lean_dec(base);
  base = next;
  return 1;
}

extern "C" const char* prove(const char* query) {
  static std::string result;
  if (!base) return "invalid";
  lean_inc(base);
  auto r = sizhi_prove(base, lean_mk_string(query));
  if (lean_io_result_is_error(r)) { lean_dec(r); return "invalid"; }
  result = lean_string_cstr(lean_io_result_get_value(r));
  lean_dec(r);
  return result.c_str();
}
