#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stddef.h>
#include <stdarg.h>
double variadic_numbers(int count, ...) {
    va_list args;
    va_start(args, count);
    int integer = va_arg(args, int);
    double real = va_arg(args, double);
    int *pointer = va_arg(args, int *);
    va_end(args);
    return count + integer + real + *pointer;
}
uint64_t echo_u64(uint64_t n){return n;}
uint32_t echo_u32(uint32_t n){return n;}
uint64_t pointer_bits(void *value) { return (uintptr_t)value; }
double add_double(double a,double b){return a+b;}
float echo_f32(float value) { return value; }
float sum_floats(float a, float b, float c, float d, float e,
                 float f, float g, float h, float i, float j) {
    return a + b + c + d + e + f + g + h + i + j;
}
float call_float_callback(float (*callback)(float), float value) { return callback(value); }
double mixed_numbers(int32_t count, double first, double second) {
    return count * 10000.0 + first * 10.0 + second;
}
void write_u32(uint32_t *p,uint32_t n){*p=n;}
int call_callback(int (*callback)(int),int n){return callback(n);}
int call_ignored_callback(void (*callback)(int, double, void *)) {
    callback(42, 125.0, NULL);
    return 7;
}
int check_ignored_callbacks(uint8_t (*boolean)(void *, void *, void *),
                            int8_t (*byte)(int), uint64_t (*wide)(double),
                            double (*real)(int), void *(*pointer)(void),
                            void (*noop)(void), void *expected) {
    noop();
    return boolean(expected, NULL, expected) == 1 && byte(123) == -42 &&
           wide(7.5) == UINT64_MAX && real(123) == 2.5 && pointer() == expected;
}
int fixture_abi(void){return 1;}

typedef struct { double x, y; } Point;
typedef struct { Point origin, size; } Rectangle;
Point offset_point(Point point, double amount) {
    return (Point){point.x + amount, point.y - amount};
}
double rectangle_area(Rectangle rectangle) {
    return rectangle.size.x * rectangle.size.y;
}
Point call_point_callback(Point (*callback)(Point), Point point) {
    return callback(point);
}
typedef struct { uint8_t tag; double value; } Tagged;
Tagged update_tagged(Tagged value) {
    value.tag++;
    value.value *= 2;
    return value;
}
int8_t echo_i8(int8_t value) { return value; }
uint8_t echo_u8(uint8_t value) { return value; }

/* Apple's documented block layout, without a UIKit dependency. Exercise the
   JS descriptor/copy/dispose callbacks with real native-owned memory. */
typedef struct {
    uintptr_t reserved, size;
    void (*copy)(void *, const void *);
    void (*dispose)(const void *);
} TestBlockDescriptor;
typedef struct {
    void *isa;
    uint32_t flags, reserved;
    void (*invoke)(void);
    TestBlockDescriptor *descriptor;
} TestBlock;
void *copy_test_block(const void *source) {
    const TestBlock *original = source;
    TestBlock *copy = malloc(original->descriptor->size);
    if (!copy) return NULL;
    memcpy(copy, source, original->descriptor->size);
    copy->descriptor->copy(copy, source);
    return copy;
}
void release_test_block(void *pointer) {
    TestBlock *block = pointer;
    block->descriptor->dispose(block);
    free(block);
}

/* Exercise callback inference across integer, floating-point and pointer
   registers, plus enough arguments to require stack slots on 64-bit hosts. */
double call_mixed_callback(double (*callback)(int32_t, int64_t, uint64_t, double,
                                             float, void *, const char *, uint32_t,
                                             int32_t, double), void *token) {
    return callback(-17, INT64_C(5000000000), UINT64_MAX, 1.25, 0.5f,
                    token, "callback text", UINT32_MAX, -29, 2.75);
}
