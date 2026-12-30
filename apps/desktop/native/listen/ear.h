// What bubble-listen uses of transcribe.cpp 0.6.0 (MIT, github.com/handy-computer/transcribe.cpp): only
// the calls below, looked up when the program runs, so the helper builds and works without it.
#ifndef BUBBLE_EAR_H
#define BUBBLE_EAR_H

#include <dlfcn.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

struct ear_load_params { uint64_t size; int32_t backend; void *device; bool no_mmap, metadata_only; };
struct ear_session_params { uint64_t size; int32_t n_threads, kv_type, n_ctx; };
struct ear_run_params {
  uint64_t size;
  int32_t task, timestamps, pnc, itn, diarize;
  const char *language, *target_language;
  bool keep_special_tags;
  const void *family;
  int32_t spec_k_drafts;
  const char *const *vocabulary;
  int32_t n_vocabulary;
  const char *prompt, *prefix;
  int32_t transcript_style;
};

typedef struct {
  void *session;
  struct ear_run_params params;
  int (*run)(void *, const float *, int, const struct ear_run_params *);
  const char *(*text)(const void *);
} bubble_ear;

static void ear_silent(int level, const char *message, void *data) { (void)level; (void)message; (void)data; }

/// NULL when it opened, else what went wrong. `language` ("en") has to stay around as long as the ear does.
static inline const char *ear_open(bubble_ear *ear, const char *library, const char *model, const char *language) {
  void *lib = dlopen(library, RTLD_NOW | RTLD_LOCAL);
  if (!lib) return "the library didn't load";
  size_t (*size)(int) = dlsym(lib, "transcribe_abi_struct_size");
  void (*log)(void (*)(int, const char *, void *), void *) = dlsym(lib, "transcribe_log_set");
  int (*backends)(void) = dlsym(lib, "transcribe_init_backends_default");
  void (*load_init)(struct ear_load_params *) = dlsym(lib, "transcribe_model_load_params_init");
  void (*session_init)(struct ear_session_params *) = dlsym(lib, "transcribe_session_params_init");
  void (*run_init)(struct ear_run_params *) = dlsym(lib, "transcribe_run_params_init");
  int (*open)(const char *, const struct ear_load_params *, const struct ear_session_params *, void **) = dlsym(lib, "transcribe_open");
  ear->run = dlsym(lib, "transcribe_run");
  ear->text = dlsym(lib, "transcribe_full_text");
  if (!size || !log || !backends || !load_init || !session_init || !run_init || !open || !ear->run || !ear->text) return "the library is another version";
  // another version may lay these out differently: then it isn't used at all
  if (size(0) != sizeof(struct ear_load_params) || size(1) != sizeof(struct ear_session_params) || size(2) != sizeof(struct ear_run_params)) return "the library is another version";
  log(ear_silent, NULL);
  backends();
  struct ear_load_params load;
  struct ear_session_params session;
  load_init(&load);
  session_init(&session);
  run_init(&ear->params);
  load.backend = 2; // the graphics chip, or not at all: the processor alone takes seconds
  ear->params.language = language;
  ear->params.timestamps = 0; // none
  ear->params.transcript_style = 2; // clean: no "um", nothing said twice; corrections stay
  return open(model, &load, &session, &ear->session) == 0 ? NULL : "the model didn't load";
}

/// The words in 16 kHz sound, or NULL when it couldn't, ran out of room or went round in circles.
static inline const char *ear_hear(bubble_ear *ear, const float *samples, int count) {
  return ear->run(ear->session, samples, count, &ear->params) == 0 ? ear->text(ear->session) : NULL;
}

#endif
