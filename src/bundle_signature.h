#ifndef NICOTINE_BUNDLE_SIGNATURE_H
#define NICOTINE_BUNDLE_SIGNATURE_H
#include <stddef.h>
#define N_BUNDLE_SIGNATURE_SIZE 72
/* Verify compressed bytes and the complete format-5 footer before inflation. */
int n_bundle_verify(const unsigned char *payload, size_t length, const unsigned char block[72]);
/* A whole executable or source bundle; native prefix is covered separately by OS signing. */
int n_bundle_verify_image(const unsigned char *image, size_t length);
#ifdef __ANDROID__
#include <jni.h>
void n_bundle_java_environment(JNIEnv *env);
#endif
#endif
