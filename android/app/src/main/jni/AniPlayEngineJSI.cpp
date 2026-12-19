#include <jni.h>
#include <jsi/jsi.h>
#include <dirent.h>
#include <errno.h>
#include <sched.h>
#include <sys/resource.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <climits>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace aniplay_engine {

using namespace facebook;

namespace {

inline char toLowerAscii(unsigned char c) {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c + ('a' - 'A')) : static_cast<char>(c);
}

inline bool isAlnumAscii(unsigned char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
}

void stripToLowerAlnum(const std::string& src, std::string& out) {
  out.clear();
  out.reserve(src.size());
  for (unsigned char ch : src) {
    if (isAlnumAscii(ch)) {
      out.push_back(toLowerAscii(ch));
    }
  }
}

void splitWordsLower(const std::string& src, std::vector<std::string>& outWords) {
  outWords.clear();
  std::string cur;
  for (unsigned char ch : src) {
    if (ch <= ' ') {
      if (!cur.empty()) {
        outWords.push_back(cur);
        cur.clear();
      }
    } else if (isAlnumAscii(ch)) {
      cur.push_back(toLowerAscii(ch));
    }
  }
  if (!cur.empty()) {
    outWords.push_back(cur);
  }
}

void buildGrams(const std::string& cleaned, std::vector<uint32_t>& uniqueSorted, size_t& rawCount) {
  uniqueSorted.clear();
  const size_t n = cleaned.size();
  if (n == 0) {
    rawCount = 0;
    return;
  }
  if (n < 3) {
    if (n == 2) {
      rawCount = 1;
      uint32_t g = (static_cast<uint32_t>(static_cast<unsigned char>(cleaned[0])) << 8) |
                   static_cast<uint32_t>(static_cast<unsigned char>(cleaned[1]));
      uniqueSorted.push_back(g);
    } else {
      rawCount = 1;
      uniqueSorted.push_back(static_cast<uint32_t>(static_cast<unsigned char>(cleaned[0])));
    }
    return;
  }
  rawCount = n - 2;
  uniqueSorted.reserve(rawCount);
  for (size_t i = 0; i < rawCount; ++i) {
    uint32_t g = (static_cast<uint32_t>(static_cast<unsigned char>(cleaned[i])) << 16) |
                 (static_cast<uint32_t>(static_cast<unsigned char>(cleaned[i + 1])) << 8) |
                 static_cast<uint32_t>(static_cast<unsigned char>(cleaned[i + 2]));
    uniqueSorted.push_back(g);
  }
  std::sort(uniqueSorted.begin(), uniqueSorted.end());
  uniqueSorted.erase(std::unique(uniqueSorted.begin(), uniqueSorted.end()), uniqueSorted.end());
}

double diceFromSorted(
    const std::vector<uint32_t>& qGrams,
    size_t qRawLen,
    const std::vector<uint32_t>& tGrams,
    size_t tRawLen) {
  if (qRawLen == 0 || tRawLen == 0) return 0.0;
  size_t i = 0, j = 0, hits = 0;
  while (i < qGrams.size() && j < tGrams.size()) {
    if (qGrams[i] == tGrams[j]) {
      ++hits;
      ++i;
      ++j;
    } else if (qGrams[i] < tGrams[j]) {
      ++i;
    } else {
      ++j;
    }
  }
  return (2.0 * static_cast<double>(hits)) / static_cast<double>(qRawLen + tRawLen);
}

int fastBoundedLevenshtein(
    const std::string& a,
    const std::string& b,
    std::vector<int>& v0,
    std::vector<int>& v1) {
  if (a == b) return 0;
  const int la = static_cast<int>(a.size());
  const int lb = static_cast<int>(b.size());
  if (la == 0) return lb;
  if (lb == 0) return la;
  if (std::abs(la - lb) > 3) return 4;

  const std::string* s1 = &a;
  const std::string* s2 = &b;
  int len1 = la;
  int len2 = lb;
  if (len1 > len2) {
    s1 = &b;
    s2 = &a;
    len1 = lb;
    len2 = la;
  }

  v0.resize(len1 + 1);
  v1.resize(len1 + 1);
  for (int i = 0; i <= len1; ++i) v0[i] = i;

  for (int i = 0; i < len2; ++i) {
    v1[0] = i + 1;
    const char c2 = (*s2)[i];
    for (int j = 0; j < len1; ++j) {
      const int cost = ((*s1)[j] == c2) ? 0 : 1;
      const int ins = v1[j] + 1;
      const int del = v0[j + 1] + 1;
      const int sub = v0[j] + cost;
      v1[j + 1] = std::min(ins, std::min(del, sub));
    }
    std::swap(v0, v1);
  }
  return v0[len1];
}

double levenshteinSimCleaned(
    const std::string& s1,
    const std::string& s2,
    std::vector<int>& v0,
    std::vector<int>& v1) {
  const size_t maxLen = std::max(s1.size(), s2.size());
  if (maxLen == 0) return 1.0;
  const int d = fastBoundedLevenshtein(s1, s2, v0, v1);
  return static_cast<double>(static_cast<int>(maxLen) - d) / static_cast<double>(maxLen);
}

// ── Synchronous C++ JSI Key-Value Store (MMKV-style memory map + atomic snapshot) ──
constexpr uint32_t KV_MAGIC = 0x564B5041; // 'APKV'
constexpr uint32_t KV_VERSION = 1;

std::mutex gKvMutex;
std::condition_variable gKvCv;
std::unordered_map<std::string, std::string> gKvStore;
std::string gKvPath;
bool gKvLoaded = false;
bool gKvWorkerStarted = false;
bool gKvImmediateFlush = false;
uint64_t gKvDirtyGen = 0;
uint64_t gKvSavedGen = 0;

bool writeKvSnapshotToDisk(const std::string& path, const std::vector<std::pair<std::string, std::string>>& items) {
  if (path.empty()) return false;
  const std::string tmpPath = path + ".tmp";
  FILE* f = std::fopen(tmpPath.c_str(), "wb");
  if (!f) return false;

  uint32_t header[3] = { KV_MAGIC, KV_VERSION, static_cast<uint32_t>(items.size()) };
  bool ok = (std::fwrite(header, sizeof(uint32_t), 3, f) == 3);
  for (size_t i = 0; ok && i < items.size(); ++i) {
    const uint32_t kLen = static_cast<uint32_t>(items[i].first.size());
    const uint32_t vLen = static_cast<uint32_t>(items[i].second.size());
    if (std::fwrite(&kLen, sizeof(uint32_t), 1, f) != 1 ||
        (kLen > 0 && std::fwrite(items[i].first.data(), 1, kLen, f) != kLen) ||
        std::fwrite(&vLen, sizeof(uint32_t), 1, f) != 1 ||
        (vLen > 0 && std::fwrite(items[i].second.data(), 1, vLen, f) != vLen)) {
      ok = false;
      break;
    }
  }
  if (ok) {
    std::fflush(f);
    fsync(fileno(f));
  }
  std::fclose(f);
  if (!ok) {
    std::remove(tmpPath.c_str());
    return false;
  }
  if (std::rename(tmpPath.c_str(), path.c_str()) != 0) {
    std::remove(tmpPath.c_str());
    return false;
  }
  return true;
}

void kvWriterWorker() {
  while (true) {
    std::string targetPath;
    uint64_t targetGen = 0;
    std::vector<std::pair<std::string, std::string>> snapshot;
    {
      std::unique_lock<std::mutex> lk(gKvMutex);
      gKvCv.wait(lk, [] { return gKvDirtyGen > gKvSavedGen; });
      if (!gKvImmediateFlush) {
        // Coalesce rapid sequential writes into one background atomic flush unless immediate flush requested
        gKvCv.wait_for(lk, std::chrono::milliseconds(80), [] { return gKvImmediateFlush; });
      }
      gKvImmediateFlush = false;
      if (gKvDirtyGen == gKvSavedGen) continue;
      targetGen = gKvDirtyGen;
      targetPath = gKvPath;
      snapshot.reserve(gKvStore.size());
      for (const auto& kv : gKvStore) {
        snapshot.emplace_back(kv.first, kv.second);
      }
    }
    if (writeKvSnapshotToDisk(targetPath, snapshot)) {
      std::lock_guard<std::mutex> lk(gKvMutex);
      if (targetGen > gKvSavedGen) gKvSavedGen = targetGen;
    }
  }
}

void initKvStore(const std::string& path) {
  std::lock_guard<std::mutex> lk(gKvMutex);
  if (!path.empty()) gKvPath = path;
  if (!gKvLoaded && !gKvPath.empty()) {
    gKvLoaded = true;
    FILE* f = std::fopen(gKvPath.c_str(), "rb");
    if (f) {
      uint32_t header[3] = { 0, 0, 0 };
      if (std::fread(header, sizeof(uint32_t), 3, f) == 3 &&
          header[0] == KV_MAGIC && header[1] == KV_VERSION && header[2] <= 100000) {
        gKvStore.reserve(header[2]);
        for (uint32_t i = 0; i < header[2]; ++i) {
          uint32_t kLen = 0;
          if (std::fread(&kLen, sizeof(uint32_t), 1, f) != 1 || kLen > 65536) break;
          std::string key(kLen, '\0');
          if (kLen > 0 && std::fread(&key[0], 1, kLen, f) != kLen) break;
          uint32_t vLen = 0;
          if (std::fread(&vLen, sizeof(uint32_t), 1, f) != 1 || vLen > 32 * 1024 * 1024) break;
          std::string val(vLen, '\0');
          if (vLen > 0 && std::fread(&val[0], 1, vLen, f) != vLen) break;
          gKvStore[std::move(key)] = std::move(val);
        }
      }
      std::fclose(f);
    }
  }
  if (!gKvWorkerStarted && !gKvPath.empty()) {
    gKvWorkerStarted = true;
    std::thread(kvWriterWorker).detach();
  }
}

} // namespace

void install(jsi::Runtime& rt, const std::string& kvPath = std::string()) {
  if (!kvPath.empty()) {
    initKvStore(kvPath);
  }
  jsi::Object engine(rt);

  auto infoFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "engineInfo"),
      0,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
        jsi::Object info(runtime);
        info.setProperty(runtime, "engine", jsi::String::createFromAscii(runtime, "aniplay_cpp_jsi"));
        info.setProperty(runtime, "version", jsi::Value(1));
        info.setProperty(runtime, "lto", jsi::Value(true));
        return info;
      });

  auto knnFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "computeKnnDistances"),
      4,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 4 || !args[0].isObject() || !args[1].isObject()) {
          return jsi::Array(runtime, 0);
        }
        jsi::Array profileArr = args[0].asObject(runtime).asArray(runtime);
        jsi::Array matrixArr = args[1].asObject(runtime).asArray(runtime);
        const size_t n = static_cast<size_t>(std::max(0.0, args[2].asNumber()));
        const size_t dim = static_cast<size_t>(std::max(1.0, args[3].asNumber()));
        if (n == 0 || profileArr.size(runtime) < dim || matrixArr.size(runtime) < n * dim) {
          return jsi::Array(runtime, 0);
        }

        std::vector<double> profile(dim);
        for (size_t d = 0; d < dim; ++d) {
          jsi::Value pv = profileArr.getValueAtIndex(runtime, d);
          profile[d] = pv.isNumber() ? pv.asNumber() : 0.0;
        }

        jsi::Array out(runtime, n);
        for (size_t i = 0; i < n; ++i) {
          double sumSq = 0.0;
          const size_t base = i * dim;
          for (size_t d = 0; d < dim; ++d) {
            jsi::Value mv = matrixArr.getValueAtIndex(runtime, base + d);
            const double mVal = mv.isNumber() ? mv.asNumber() : 0.0;
            const double diff = profile[d] - mVal;
            sumSq += diff * diff;
          }
          out.setValueAtIndex(runtime, i, jsi::Value(std::sqrt(sumSq)));
        }
        return out;
      });

  auto textFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "computeTextBatchScores"),
      2,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isObject()) {
          return jsi::Array(runtime, 0);
        }
        const std::string rawQuery = args[0].asString(runtime).utf8(runtime);
        jsi::Array candArr = args[1].asObject(runtime).asArray(runtime);
        const size_t n = candArr.size(runtime);
        if (n == 0) {
          return jsi::Array(runtime, 0);
        }

        std::string cleanQuery;
        stripToLowerAlnum(rawQuery, cleanQuery);
        std::vector<uint32_t> qGrams;
        size_t qRawLen = 0;
        buildGrams(cleanQuery, qGrams, qRawLen);

        std::vector<std::string> qWords;
        splitWordsLower(rawQuery, qWords);

        std::vector<uint32_t> tGrams;
        std::string cleanCand;
        std::vector<std::string> tWords;
        std::vector<int> v0;
        std::vector<int> v1;

        jsi::Array out(runtime, n * 2);
        for (size_t i = 0; i < n; ++i) {
          jsi::Value val = candArr.getValueAtIndex(runtime, i);
          if (!val.isString()) {
            out.setValueAtIndex(runtime, i * 2, jsi::Value(0.0));
            out.setValueAtIndex(runtime, i * 2 + 1, jsi::Value(0.0));
            continue;
          }
          const std::string rawTitle = val.asString(runtime).utf8(runtime);
          stripToLowerAlnum(rawTitle, cleanCand);

          size_t tRawLen = 0;
          buildGrams(cleanCand, tGrams, tRawLen);
          const double dice = diceFromSorted(qGrams, qRawLen, tGrams, tRawLen);

          double lev = levenshteinSimCleaned(cleanQuery, cleanCand, v0, v1);
          splitWordsLower(rawTitle, tWords);
          if (!qWords.empty() && !tWords.empty()) {
            double totalWordSim = 0.0;
            for (const auto& qw : qWords) {
              double bestW = 0.0;
              for (const auto& tw : tWords) {
                const double s = levenshteinSimCleaned(qw, tw, v0, v1);
                if (s > bestW) bestW = s;
              }
              totalWordSim += bestW;
            }
            const double wordAvg = totalWordSim / static_cast<double>(qWords.size());
            if (wordAvg > lev) lev = wordAvg;
          }

          out.setValueAtIndex(runtime, i * 2, jsi::Value(dice));
          out.setValueAtIndex(runtime, i * 2 + 1, jsi::Value(lev));
        }
        return out;
      });

  auto kvGetFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvGet"),
      1,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString()) return jsi::Value::null();
        const std::string key = args[0].asString(runtime).utf8(runtime);
        std::lock_guard<std::mutex> lk(gKvMutex);
        auto it = gKvStore.find(key);
        if (it == gKvStore.end()) return jsi::Value::null();
        return jsi::String::createFromUtf8(runtime, it->second);
      });

  auto kvSetFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvSet"),
      2,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isString()) return jsi::Value(false);
        std::string key = args[0].asString(runtime).utf8(runtime);
        std::string val = args[1].asString(runtime).utf8(runtime);
        {
          std::lock_guard<std::mutex> lk(gKvMutex);
          gKvStore[std::move(key)] = std::move(val);
          ++gKvDirtyGen;
        }
        gKvCv.notify_one();
        return jsi::Value(true);
      });

  auto kvRemoveFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvRemove"),
      1,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString()) return jsi::Value(false);
        const std::string key = args[0].asString(runtime).utf8(runtime);
        bool erased = false;
        {
          std::lock_guard<std::mutex> lk(gKvMutex);
          erased = gKvStore.erase(key) > 0;
          if (erased) ++gKvDirtyGen;
        }
        if (erased) gKvCv.notify_one();
        return jsi::Value(erased);
      });

  auto kvClearFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvClear"),
      0,
      [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
        {
          std::lock_guard<std::mutex> lk(gKvMutex);
          gKvStore.clear();
          ++gKvDirtyGen;
        }
        gKvCv.notify_one();
        return jsi::Value(true);
      });

  auto kvKeysFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvKeys"),
      1,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string prefix;
        if (count >= 1 && args[0].isString()) {
          prefix = args[0].asString(runtime).utf8(runtime);
        }
        std::vector<std::string> keys;
        {
          std::lock_guard<std::mutex> lk(gKvMutex);
          keys.reserve(gKvStore.size());
          for (const auto& kv : gKvStore) {
            if (prefix.empty() || kv.first.compare(0, prefix.size(), prefix) == 0) {
              keys.push_back(kv.first);
            }
          }
        }
        jsi::Array out(runtime, keys.size());
        for (size_t i = 0; i < keys.size(); ++i) {
          out.setValueAtIndex(runtime, i, jsi::String::createFromUtf8(runtime, keys[i]));
        }
        return out;
      });

  auto kvMultiGetFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvMultiGet"),
      1,
      [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::vector<std::pair<std::string, std::string>> entries;
        if (count >= 1 && args[0].isObject()) {
          jsi::Array req = args[0].asObject(runtime).asArray(runtime);
          const size_t n = req.size(runtime);
          entries.reserve(n);
          std::lock_guard<std::mutex> lk(gKvMutex);
          for (size_t i = 0; i < n; ++i) {
            jsi::Value kVal = req.getValueAtIndex(runtime, i);
            if (!kVal.isString()) continue;
            std::string k = kVal.asString(runtime).utf8(runtime);
            auto it = gKvStore.find(k);
            if (it != gKvStore.end()) entries.emplace_back(k, it->second);
          }
        } else {
          std::lock_guard<std::mutex> lk(gKvMutex);
          entries.reserve(gKvStore.size());
          for (const auto& kv : gKvStore) {
            entries.emplace_back(kv.first, kv.second);
          }
        }
        jsi::Array out(runtime, entries.size());
        for (size_t i = 0; i < entries.size(); ++i) {
          jsi::Array pair(runtime, 2);
          pair.setValueAtIndex(runtime, 0, jsi::String::createFromUtf8(runtime, entries[i].first));
          pair.setValueAtIndex(runtime, 1, jsi::String::createFromUtf8(runtime, entries[i].second));
          out.setValueAtIndex(runtime, i, std::move(pair));
        }
        return out;
      });

  auto kvFlushSyncFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvFlushSync"),
      0,
      [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
        std::string targetPath;
        uint64_t targetGen = 0;
        std::vector<std::pair<std::string, std::string>> snapshot;
        {
          std::lock_guard<std::mutex> lk(gKvMutex);
          if (gKvDirtyGen == gKvSavedGen || gKvPath.empty()) return jsi::Value(true);
          targetGen = gKvDirtyGen;
          targetPath = gKvPath;
          snapshot.reserve(gKvStore.size());
          for (const auto& kv : gKvStore) snapshot.emplace_back(kv.first, kv.second);
        }
        if (writeKvSnapshotToDisk(targetPath, snapshot)) {
          std::lock_guard<std::mutex> lk(gKvMutex);
          if (targetGen > gKvSavedGen) gKvSavedGen = targetGen;
          return jsi::Value(true);
        }
        return jsi::Value(false);
      });

  auto kvByteSizeFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvByteSize"),
      0,
      [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
        size_t bytes = 0;
        std::lock_guard<std::mutex> lk(gKvMutex);
        for (const auto& kv : gKvStore) {
          bytes += kv.first.size() + kv.second.size();
        }
        return jsi::Value(static_cast<double>(bytes));
      });

  auto kvFlushAsyncFn = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "kvFlushAsync"),
      0,
      [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
        std::lock_guard<std::mutex> lk(gKvMutex);
        if (gKvDirtyGen > gKvSavedGen && !gKvPath.empty()) {
          gKvImmediateFlush = true;
          gKvCv.notify_one();
        }
        return jsi::Value(true);
      });

  engine.setProperty(rt, "engineInfo", std::move(infoFn));
  engine.setProperty(rt, "computeKnnDistances", std::move(knnFn));
  engine.setProperty(rt, "computeTextBatchScores", std::move(textFn));
  engine.setProperty(rt, "kvGet", std::move(kvGetFn));
  engine.setProperty(rt, "kvSet", std::move(kvSetFn));
  engine.setProperty(rt, "kvRemove", std::move(kvRemoveFn));
  engine.setProperty(rt, "kvClear", std::move(kvClearFn));
  engine.setProperty(rt, "kvKeys", std::move(kvKeysFn));
  engine.setProperty(rt, "kvMultiGet", std::move(kvMultiGetFn));
  engine.setProperty(rt, "kvFlushSync", std::move(kvFlushSyncFn));
  engine.setProperty(rt, "kvFlushAsync", std::move(kvFlushAsyncFn));
  engine.setProperty(rt, "kvByteSize", std::move(kvByteSizeFn));
  rt.global().setProperty(rt, "__AniPlayCppEngine", std::move(engine));
}

struct CpuTopologyInfo {
  int cpuCount = 0;
  long minFreqKhz = 0;
  long maxFreqKhz = 0;
  int fastCoreCount = 0;
  int primeCoreCount = 0;
  bool hasHeterogeneousCores = false;
  bool hasFastMask = false;
  bool hasPrimeMask = false;
  cpu_set_t fastCoreMask;
  cpu_set_t primeCoreMask;
};

const CpuTopologyInfo& getCpuTopology() {
  static CpuTopologyInfo info;
  static std::once_flag once;
  std::call_once(once, []() {
    CPU_ZERO(&info.fastCoreMask);
    CPU_ZERO(&info.primeCoreMask);
    long nconf = sysconf(_SC_NPROCESSORS_CONF);
    if (nconf <= 0 || nconf > CPU_SETSIZE) {
      return;
    }
    int total = static_cast<int>(nconf);
    info.cpuCount = total;
    std::vector<long> freqs(total, 0);
    long minF = LONG_MAX;
    long maxF = 0;
    int validCount = 0;
    char path[128];
    for (int i = 0; i < total; ++i) {
      std::snprintf(path, sizeof(path), "/sys/devices/system/cpu/cpu%d/cpufreq/cpuinfo_max_freq", i);
      FILE* f = std::fopen(path, "r");
      if (!f) continue;
      long freq = 0;
      if (std::fscanf(f, "%ld", &freq) == 1 && freq > 0) {
        freqs[i] = freq;
        if (freq < minF) minF = freq;
        if (freq > maxF) maxF = freq;
        ++validCount;
      }
      std::fclose(f);
    }
    if (validCount < 2 || maxF <= minF) {
      info.minFreqKhz = (validCount > 0 && maxF > 0) ? maxF : 0;
      info.maxFreqKhz = info.minFreqKhz;
      return;
    }
    info.minFreqKhz = minF;
    info.maxFreqKhz = maxF;
    info.hasHeterogeneousCores = true;
    int fastCount = 0;
    int primeCount = 0;
    long primeCutoff = maxF - (maxF - minF) / 4;
    for (int i = 0; i < total; ++i) {
      if (freqs[i] > minF) {
        CPU_SET(i, &info.fastCoreMask);
        ++fastCount;
      }
      if (freqs[i] >= primeCutoff) {
        CPU_SET(i, &info.primeCoreMask);
        ++primeCount;
      }
    }
    info.fastCoreCount = fastCount;
    info.primeCoreCount = primeCount;
    info.hasFastMask = (fastCount > 0 && fastCount < total);
    info.hasPrimeMask = (primeCount > 0 && primeCount < total);
  });
  return info;
}

} // namespace aniplay_engine

extern "C" JNIEXPORT jboolean JNICALL
Java_com_aniplay_aniplay_AniPlayNativeModule_nativePinCurrentThreadToBigCores(
    JNIEnv* /*env*/,
    jobject /*thiz*/,
    jboolean includeMidCores) {
  const auto& topo = aniplay_engine::getCpuTopology();
  if (!topo.hasHeterogeneousCores) {
    return JNI_FALSE;
  }
  const cpu_set_t* targetMask = nullptr;
  if (includeMidCores && topo.hasFastMask) {
    targetMask = &topo.fastCoreMask;
  } else if (topo.hasPrimeMask) {
    targetMask = &topo.primeCoreMask;
  } else if (topo.hasFastMask) {
    targetMask = &topo.fastCoreMask;
  }
  if (targetMask == nullptr) {
    return JNI_FALSE;
  }
  // Best-effort affinity; vendor cgroups/SELinux may deny on some ROMs without harm.
  int rc = sched_setaffinity(0, sizeof(cpu_set_t), targetMask);
  return (rc == 0) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_aniplay_aniplay_AniPlayNativeModule_nativeGetCpuTopologySummary(
    JNIEnv* env,
    jobject /*thiz*/) {
  if (env == nullptr) return nullptr;
  const auto& topo = aniplay_engine::getCpuTopology();
  char buf[160];
  std::snprintf(
      buf,
      sizeof(buf),
      "cpus=%d,hetero=%d,fast=%d,prime=%d,minKhz=%ld,maxKhz=%ld",
      topo.cpuCount,
      topo.hasHeterogeneousCores ? 1 : 0,
      topo.fastCoreCount,
      topo.primeCoreCount,
      topo.minFreqKhz,
      topo.maxFreqKhz);
  return env->NewStringUTF(buf);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_aniplay_aniplay_AniPlayNativeModule_nativePinProcessHotThreads(
    JNIEnv* /*env*/,
    jobject /*thiz*/) {
  const auto& topo = aniplay_engine::getCpuTopology();
  if (!topo.hasHeterogeneousCores || !topo.hasFastMask) {
    return 0;
  }
  DIR* dir = opendir("/proc/self/task");
  if (dir == nullptr) {
    return 0;
  }
  int pinned = 0;
  struct dirent* entry = nullptr;
  char path[96];
  char comm[32];
  while ((entry = readdir(dir)) != nullptr) {
    if (entry->d_name[0] < '0' || entry->d_name[0] > '9') {
      continue;
    }
    char* endPtr = nullptr;
    long tidVal = std::strtol(entry->d_name, &endPtr, 10);
    if (tidVal <= 0 || endPtr == nullptr || *endPtr != '\0') {
      continue;
    }
    std::snprintf(path, sizeof(path), "/proc/self/task/%ld/comm", tidVal);
    FILE* f = std::fopen(path, "r");
    if (f == nullptr) {
      continue;
    }
    if (std::fgets(comm, sizeof(comm), f) != nullptr) {
      size_t len = std::strlen(comm);
      while (len > 0 && (comm[len - 1] == '\n' || comm[len - 1] == '\r')) {
        comm[--len] = '\0';
      }
      const bool allowMediaPin = topo.fastCoreCount >= 4;
      bool isHot =
          std::strcmp(comm, "RenderThread") == 0 ||
          std::strncmp(comm, "mqt_js", 6) == 0 ||
          std::strncmp(comm, "mqt_v_native", 12) == 0 ||
          (allowMediaPin && (
            std::strncmp(comm, "ExoPlayer:Playb", 15) == 0 ||
            std::strncmp(comm, "ExoPlayer:Loade", 15) == 0 ||
            std::strncmp(comm, "MediaCodec_loop", 15) == 0
          ));
      if (isHot) {
        if (sched_setaffinity(static_cast<pid_t>(tidVal), sizeof(cpu_set_t), &topo.fastCoreMask) == 0) {
          ++pinned;
        }
      }
    }
    std::fclose(f);
  }
  closedir(dir);
  return static_cast<jint>(pinned);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_aniplay_aniplay_AniPlayNativeModule_nativeInstallJsi(
    JNIEnv* env,
    jobject /*thiz*/,
    jlong runtimePtr,
    jstring kvPathStr) {
  if (runtimePtr == 0) {
    return JNI_FALSE;
  }
  auto* rt = reinterpret_cast<facebook::jsi::Runtime*>(runtimePtr);
  if (rt == nullptr) {
    return JNI_FALSE;
  }
  std::string kvPath;
  if (kvPathStr != nullptr && env != nullptr) {
    const char* chars = env->GetStringUTFChars(kvPathStr, nullptr);
    if (chars != nullptr) {
      kvPath.assign(chars);
      env->ReleaseStringUTFChars(kvPathStr, chars);
    }
  }
  aniplay_engine::install(*rt, kvPath);
  return JNI_TRUE;
}
