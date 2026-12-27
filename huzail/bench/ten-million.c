/* The same two searches as ten-million.js, in C, on the same data.
   usage: ten-million <prints.bin> <targets.bin> */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

#define BUCKETS 262144

static double now_ms(void) {
  struct timespec t;
  timespec_get(&t, TIME_UTC);
  return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

static uint64_t *read_file(const char *path, size_t *count) {
  FILE *f = fopen(path, "rb");
  if (!f) { perror(path); exit(1); }
  fseek(f, 0, SEEK_END);
  long bytes = ftell(f);
  rewind(f);
  uint64_t *data = malloc(bytes);
  if (fread(data, 1, bytes, f) != (size_t)bytes) exit(1);
  fclose(f);
  *count = bytes / 8;
  return data;
}

static int scan(uint64_t target, const uint64_t *prints, size_t n, int limit) {
  int count = 0;
  for (size_t i = 0; i < n; i++) count += __builtin_popcountll(target ^ prints[i]) <= limit;
  return count;
}

static uint32_t bucket(uint64_t fp, int band) {
  return band * 65536u + (uint32_t)((fp >> (band * 16)) & 0xffff);
}

static void build(const uint64_t *prints, int n, int *start, int *ids) {
  memset(start, 0, (BUCKETS + 1) * sizeof *start);
  for (int i = 0; i < n; i++)
    for (int band = 0; band < 4; band++) start[bucket(prints[i], band)]++;
  for (int b = 1; b < BUCKETS; b++) start[b] += start[b - 1];
  for (int i = n - 1; i >= 0; i--)
    for (int band = 0; band < 4; band++) ids[--start[bucket(prints[i], band)]] = i;
  start[BUCKETS] = 4 * n;
}

typedef struct {
  uint64_t target;
  const uint64_t *prints;
  const int *start, *ids;
  int *hits;
  int band, radius, limit, count;
} Query;

static void visit(Query *q, uint32_t key) {
  for (int p = q->start[key]; p < q->start[key + 1]; p++) {
    int id = q->ids[p];
    uint64_t difference = q->prints[id] ^ q->target;
    if (__builtin_popcountll(difference) > q->limit) continue;
    int repeat = 0;
    for (int e = 0; e < q->band; e++)
      if (__builtin_popcountll((difference >> (e * 16)) & 0xffff) <= q->radius) repeat = 1;
    if (!repeat) q->hits[q->count++] = id;
  }
}

static int search(Query *q) {
  q->count = 0;
  q->radius = q->limit / 4;
  for (q->band = 0; q->band < 4; q->band++) {
    uint32_t home = bucket(q->target, q->band);
    visit(q, home);
    if (q->radius < 1) continue;
    for (int i = 0; i < 16; i++) {
      uint32_t one = home ^ (1u << i);
      visit(q, one);
      if (q->radius < 2) continue;
      for (int j = i + 1; j < 16; j++) {
        uint32_t two = one ^ (1u << j);
        visit(q, two);
        if (q->radius < 3) continue;
        for (int k = j + 1; k < 16; k++) visit(q, two ^ (1u << k));
      }
    }
  }
  return q->count;
}

int main(int argc, char **argv) {
  if (argc != 3) return 1;
  size_t n, m;
  uint64_t *prints = read_file(argv[1], &n);
  uint64_t *targets = read_file(argv[2], &m);
  int *start = malloc((BUCKETS + 1) * sizeof *start);
  int *ids = malloc(4 * n * sizeof *ids);
  int *hits = malloc(n * sizeof *hits);

  double t = now_ms();
  build(prints, (int)n, start, ids);
  double build_ms = now_ms() - t;

  Query q = { 0, prints, start, ids, hits, 0, 0, 0, 0 };
  int limits[] = { 3, 10 };
  double index_ms[2];
  long found[2] = { 0, 0 };
  for (int l = 0; l < 2; l++) {
    q.limit = limits[l];
    for (size_t i = 0; i < m; i++) { q.target = targets[i]; search(&q); } /* warm up */
    t = now_ms();
    for (size_t i = 0; i < m; i++) { q.target = targets[i]; found[l] += search(&q); }
    index_ms[l] = (now_ms() - t) / m;
  }

  long scanned = 0;
  t = now_ms();
  for (int i = 0; i < 10; i++) scanned += scan(targets[i], prints, n, 10);
  double scan_ms = (now_ms() - t) / 10;

  printf("{\"build\":%f,\"index3\":%f,\"index10\":%f,\"scan\":%f,\"found3\":%ld,\"found10\":%ld,\"scanned\":%ld}\n",
         build_ms, index_ms[0], index_ms[1], scan_ms, found[0], found[1], scanned);
  return 0;
}
