"""Check the exact changed branch from a local, trusted WebKit checkout.
The harness uses std::mutex and a synthetic cursor, not the WebKit engine.
Run python3 check-path.py <clean WebKit source root> <patch file>.
"""
from pathlib import Path
import subprocess, sys, shutil, tempfile

root, patch = (Path(arg).resolve() for arg in sys.argv[1:])
path = Path("Source/WebCore/Modules/webaudio/AudioBufferSourceNode.cpp")
cpp = r"""
#include <cassert>
#include <latch>
#include <mutex>
#include <thread>
#include <cstdio>
struct DisableMallocRestrictionsForCurrentThreadScope { };
struct Context {
    bool offline;
    bool isOfflineContext() { return offline; }
};
struct Bus {
    unsigned frames = 0;
    void zero() {frames += 128;}
    Bus* operator->() {return this;}
};
struct ProcessLock {
    std::mutex m;
    std::latch collided {1};
    bool tryLock() {
        if (m.try_lock()) return true;
        collided.count_down();
        return false;
    }
    void lock() {m.lock();}
};
struct Source {
    ProcessLock m_processLock;
    Bus outputBus;
    Context ctx;
    Context& context() { return ctx; }
    unsigned cursor = 0;
    void process() {
        // INSERT SOURCE
        std::lock_guard guard(m_processLock.m, std::adopt_lock);
        cursor += 128;
    }
};
int main() {
    for (bool offline : { false, true }) {
        Source source;
        source.ctx.offline = offline;
        source.process();
        std::unique_lock writer(source.m_processLock.m);
        std::thread renderer([&] { source.process(); });
        source.m_processLock.collided.wait();
        if (!offline) {
            // The device thread must be able to return before the writer.
            renderer.join();
            writer.unlock();
        } else {
            writer.unlock();
            renderer.join();
        }
        source.process();
        std::printf("%s, silent frames %u, consumed %u of 384\n",
            offline ? "offline" : "live", source.outputBus.frames, source.cursor);
        bool wait = PATCHED && offline;
        assert(source.outputBus.frames == (wait ? 0u : 128u));
        assert(source.cursor == (wait ? 384u : 256u));
    }
}
"""
with tempfile.TemporaryDirectory() as work:
    dest = Path(work) / path
    dest.parent.mkdir(parents=True)
    shutil.copyfile(root / path, dest)
    for fixed in (False, True):
        if fixed:
            subprocess.run(["git", "apply", str(patch)], cwd=work, check=True)
        source = dest.read_text()
        start = source.index("if (!m_processLock.tryLock())", source.index("void AudioBufferSourceNode::process("))
        end = source.index("Locker locker { AdoptLock, m_processLock };", start)
        program = cpp.replace("// INSERT SOURCE", source[start:end]).replace("PATCHED", str(fixed).lower())
        Path(work, "check.cpp").write_text(program)
        subprocess.run(["c++", "-std=c++20", "-pthread", "-O2", "check.cpp", "-o", "check"], cwd=work, check=True)
        print("Patched" if fixed else "Original", flush=True)
        subprocess.run(["./check"], cwd=work, timeout=5, check=True)
