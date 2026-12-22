/**
 * The Python side. MuScriptor is a PyTorch package, so the calls into it are Python; everything else is TypeScript.
 * Given to the environment's own Python on stdin, so the extension ships no Python file.
 *
 * Arguments: what to do, its settings as JSON, and the file to write the answer to, as JSON.
 */
export const SCRIPT = String.raw`
import json, os, sys, threading, time, warnings

what, given, out = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"  # they would end up in error messages
if what != "fetch":
    os.environ["HF_HUB_OFFLINE"] = "1"  # before the library is loaded: only fetch goes online


def end_with(parent):
    """Stop when swamp is gone: killed, it can't stop us, and we would keep the GPU."""
    while os.getppid() == parent:
        time.sleep(1)
    os._exit(1)


threading.Thread(target=end_with, args=(os.getppid(),), daemon=True).start()

FILES = ["model.safetensors", "config.json"]


def repo(size):
    return "MuScriptor/muscriptor-" + size


def fetch(size, revision):
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import (
        GatedRepoError, HfHubHTTPError, LocalEntryNotFoundError, RepositoryNotFoundError, RevisionNotFoundError)
    page = "https://huggingface.co/" + repo(size)
    try:
        path = snapshot_download(repo(size), revision=revision, allow_patterns=FILES)
    except RevisionNotFoundError:
        whose = [w["model"] for w in weights() if w["revision"] == revision]
        sys.exit("weightsRevision %s is not one of the %s weights%s. Each size has revisions of its own, listed at "
                 "%s/commits/main: give one of those, or null for the newest"
                 % (revision, size, ": it belongs to " + whose[0] if whose else "", page))
    except LocalEntryNotFoundError:
        sys.exit("the %s weights aren't on this machine and Hugging Face can't be reached" % size)
    except (GatedRepoError, RepositoryNotFoundError, HfHubHTTPError) as e:
        if getattr(e.response, "status_code", None) not in (401, 403, 404):
            raise
        sys.exit("Hugging Face refused the %s weights. Each size has a licence of its own to accept: do that at %s, "
                 "sign in on this machine with 'uvx hf auth login', then try again" % (size, page))
    if not os.path.exists(os.path.join(path, FILES[0])):
        sys.exit("revision %s of the %s weights has no %s in it. Take a later one from %s/commits/main, or null for "
                 "the newest" % (os.path.basename(path), size, FILES[0], page))
    from importlib.metadata import distributions
    return {"revision": os.path.basename(path), "packages": sorted("%s==%s" % (d.name, d.version) for d in distributions())}


def weights():
    """The MuScriptor weights in Hugging Face's cache."""
    from huggingface_hub import scan_cache_dir
    from huggingface_hub.errors import CacheNotFound
    try:
        repos = scan_cache_dir().repos
    except CacheNotFound:
        return []
    return [{"model": r.repo_id.removeprefix(repo("")), "revision": v.commit_hash, "bytes": v.size_on_disk, "main": "main" in v.refs}
            for r in repos if r.repo_id.startswith(repo("")) for v in r.revisions]


def delete(revisions):
    from huggingface_hub import scan_cache_dir
    scan_cache_dir().delete_revisions(*revisions).execute()
    return weights()


def transcribe(audio, model, revision, device, instruments, beamSize, cfgCoef, temperature, batchSize):
    from huggingface_hub import hf_hub_download
    from huggingface_hub.errors import LocalEntryNotFoundError
    try:
        path = hf_hub_download(repo(model), FILES[0], revision=revision)
    except LocalEntryNotFoundError:
        return {"missing": True}
    import torch
    from muscriptor import NoteEndEvent, NoteStartEvent, TranscriptionModel
    # MuScriptor only warns when it gives up on a piece of the audio.
    warnings.simplefilter("always")
    cut, show = [], warnings.showwarning
    warnings.showwarning = lambda message, *more: (cut.append(1) if "did not emit EOS" in str(message) else None, show(message, *more))
    began = time.monotonic()
    loaded = TranscriptionModel.load_model(path, device=None if device == "auto" else device)
    # Not public, and needed at the end: a version without them should fail before the long part.
    used, program = loaded._device.type, loaded._program_for_instrument
    program("voice")
    ready = time.monotonic()
    raw, held = [], {}
    for ev in loaded.transcribe(
        audio, instruments=instruments or None, beam_size=beamSize, cfg_coef=cfgCoef, batch_size=batchSize,
        # Batches can't carry held notes from one piece of the audio to the next.
        prelude_forcing=batchSize == 1,
        use_sampling=temperature is not None, temperature=1.0 if temperature is None else temperature,
    ):
        if isinstance(ev, NoteStartEvent):
            held[ev.index] = ev
        elif isinstance(ev, NoteEndEvent):
            on = held.pop(ev.start_event_index, None)
            if on is not None:
                raw.append((on.pitch, on.start_time, ev.end_time, on.instrument))
    raw.sort(key=lambda n: (n[1], n[0], n[3]))
    if held:
        sys.exit("%d notes never ended: this version of MuScriptor works differently" % len(held))
    return {
        "revision": os.path.basename(os.path.dirname(path)), "device": used, "cutShort": len(cut),
        "loadSec": round(ready - began, 1), "transcribeSec": round(time.monotonic() - ready, 1),
        "peakGpuMb": round(torch.cuda.max_memory_reserved() / 2**20) if used == "cuda" else None,
        "programs": {i: program(i) for i in sorted({n[3] for n in raw} - {"drums"})},
        "notes": [[p, round(s, 4), round(e, 4), i] for p, s, e, i in raw if i != "drums"],
        "drums": [[p, round(s, 4)] for p, s, _, i in raw if i == "drums"],
    }


answer = {"fetch": fetch, "weights": weights, "delete": delete, "transcribe": transcribe}[what](**given)
with open(out, "w") as f:
    json.dump(answer, f)
`;
