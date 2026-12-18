#include <napi/native_api.h>
#include <stdlib.h>

extern char *wave_request(const char *, const char *);
extern void wave_release(char *);

static char *string_arg(napi_env env, napi_value value, size_t limit) {
    size_t count = 0;
    if (napi_get_value_string_utf8(env, value, NULL, 0, &count) != napi_ok || count > limit) return NULL;
    char *s = malloc(count + 1);
    if (s && napi_get_value_string_utf8(env, value, s, count + 1, &count) != napi_ok) {
        free(s);
        return NULL;
    }
    return s;
}
static napi_value dispatch(napi_env env, napi_callback_info info) {
    napi_value args[2], result = NULL;
    size_t argc = 2;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2) return NULL;
    char *request = string_arg(env, args[0], 256 * 1024);
    char *dir = string_arg(env, args[1], 4096);
    if (request && dir) {
        char *response = wave_request(request, dir);
        napi_create_string_utf8(env, response, NAPI_AUTO_LENGTH, &result);
        wave_release(response);
    }
    free(dir);
    free(request);
    if (!result) napi_throw_error(env, NULL, "Invalid request");
    return result;
}
static napi_value init(napi_env env, napi_value exports) {
    napi_property_descriptor method = { "dispatch", NULL, dispatch, NULL, NULL, NULL, napi_default, NULL };
    napi_define_properties(env, exports, 1, &method);
    return exports;
}
static napi_module module = { .nm_version = 1, .nm_register_func = init, .nm_modname = "wavepilot" };
__attribute__((constructor)) static void register_wavepilot(void) { napi_module_register(&module); }
