#!/usr/bin/env python3
"""Verify Android APK/AAB 64-bit native libraries satisfy 16 KB page alignment.

Checks:
1. Every ELF64 `.so` inside `lib/<abi>/*.so` (APK) or `base/lib/<abi>/*.so` (AAB)
   declares `PT_LOAD` `p_align >= 16384` (0x4000) and power-of-two alignment.
2. For APKs, every uncompressed (`ZIP_STORED`) ELF64 `.so` begins at a ZIP local
   file data offset divisible by 16384 (16 KB) so Android can `mmap` it directly
   on 16 KB page-size devices without `dlopen` failure.
3. Fails cleanly if native `.so` files are present with 0 ELF64 libraries (32-bit-only)
   unless `--allow-32bit-only` is passed.

Usage:
  python scripts/check-apk-16kb.py <apk-or-aab-path> [--allow-no-so] [--allow-32bit-only]
  python scripts/check-apk-16kb.py --self-test
"""

from __future__ import annotations

import io
import struct
import sys
import zipfile
from pathlib import Path

ELF_MAGIC = b"\x7fELF"
ELFCLASS64 = 2
ELFDATA2LSB = 1
ELFDATA2MSB = 2
PT_LOAD = 1
MIN_PAGE_ALIGN = 16384  # 16 KiB
LOCAL_FILE_HEADER_SIG = b"PK\x03\x04"


class ElfParseError(Exception):
    pass


def inspect_elf64_load_alignments(data: bytes) -> list[int]:
    if len(data) < 64 or data[:4] != ELF_MAGIC:
        raise ElfParseError("Not a valid ELF binary")

    ei_class = data[4]
    ei_data = data[5]
    if ei_class != ELFCLASS64:
        return []

    if ei_data == ELFDATA2LSB:
        endian = "<"
    elif ei_data == ELFDATA2MSB:
        endian = ">"
    else:
        raise ElfParseError(f"Unsupported ELF endianness byte: {ei_data}")

    (e_phoff,) = struct.unpack_from(f"{endian}Q", data, 32)
    e_phentsize, e_phnum = struct.unpack_from(f"{endian}HH", data, 54)

    if e_phnum == 0 or e_phentsize < 56:
        raise ElfParseError(f"Invalid ELF64 program header table (phnum={e_phnum}, phentsize={e_phentsize})")

    end_offset = e_phoff + e_phentsize * e_phnum
    if end_offset > len(data):
        raise ElfParseError("ELF64 program header table extends past EOF")

    load_alignments: list[int] = []
    for idx in range(e_phnum):
        ph_off = e_phoff + idx * e_phentsize
        p_type, _p_flags, _p_off, _p_vaddr, _p_paddr, _p_filesz, _p_memsz, p_align = struct.unpack_from(
            f"{endian}IIQQQQQQ", data, ph_off
        )
        if p_type == PT_LOAD:
            load_alignments.append(p_align)

    if not load_alignments:
        raise ElfParseError("ELF64 binary has zero PT_LOAD segments")
    return load_alignments


def is_power_of_two(val: int) -> bool:
    return val > 0 and (val & (val - 1)) == 0


def compute_zip_data_offset(zf: zipfile.ZipFile, info: zipfile.ZipInfo) -> int:
    fp = zf.fp
    if fp is None:
        raise ValueError("ZipFile has no underlying file pointer")
    saved_pos = fp.tell()
    try:
        fp.seek(info.header_offset)
        lfh = fp.read(30)
        if len(lfh) != 30 or lfh[:4] != LOCAL_FILE_HEADER_SIG:
            raise ValueError(f"Invalid ZIP local file header at offset {info.header_offset}")
        fname_len, extra_len = struct.unpack_from("<HH", lfh, 26)
        return info.header_offset + 30 + fname_len + extra_len
    finally:
        fp.seek(saved_pos)


def check_apk_zip(
    zf: zipfile.ZipFile,
    source_label: str,
    allow_no_so: bool = False,
    allow_32bit_only: bool = False,
    is_aab: bool = False,
) -> tuple[bool, list[str]]:
    so_entries = [
        info
        for info in zf.infolist()
        if (info.filename.startswith("lib/") or "/lib/" in info.filename) and info.filename.endswith(".so")
    ]
    logs: list[str] = []

    if not so_entries:
        msg = f"[check-apk-16kb] {source_label}: 0 native .so libraries found."
        logs.append(msg)
        return (allow_no_so, logs)

    failures = 0
    checked_64 = 0
    skipped_32 = 0

    for info in sorted(so_entries, key=lambda item: item.filename):
        parts = info.filename.split("/")
        abi = parts[-2] if len(parts) >= 2 else "unknown"
        data = zf.read(info)

        if len(data) < 64 or data[:4] != ELF_MAGIC:
            failures += 1
            logs.append(f"  FAIL  {info.filename}: invalid ELF header")
            continue

        ei_class = data[4]
        if ei_class != ELFCLASS64:
            skipped_32 += 1
            logs.append(f"  SKIP  {info.filename} (32-bit ELF, ABI={abi})")
            continue

        checked_64 += 1
        try:
            aligns = inspect_elf64_load_alignments(data)
        except ElfParseError as exc:
            failures += 1
            logs.append(f"  FAIL  {info.filename}: {exc}")
            continue

        min_align = min(aligns)
        elf_valid = all(a >= MIN_PAGE_ALIGN and is_power_of_two(a) for a in aligns)
        zip_stored = info.compress_type == zipfile.ZIP_STORED

        zip_offset_info = "compressed"
        zip_offset_ok = True
        if zip_stored and not is_aab:
            try:
                data_offset = compute_zip_data_offset(zf, info)
                zip_offset_ok = (data_offset % MIN_PAGE_ALIGN) == 0
                zip_offset_info = f"zip_offset={data_offset}(mod16k={data_offset % MIN_PAGE_ALIGN})"
            except ValueError as exc:
                zip_offset_ok = False
                zip_offset_info = f"zip_offset_err={exc}"
        elif zip_stored and is_aab:
            zip_offset_info = "aab_stored(aligned_by_bundletool)"

        valid = elf_valid and zip_offset_ok
        status = "PASS" if valid else "FAIL"
        if not valid:
            failures += 1
        reasons = []
        if not elf_valid:
            reasons.append(f"min_p_align={min_align}<{MIN_PAGE_ALIGN}")
        if not zip_offset_ok:
            reasons.append("uncompressed_zip_offset_not_16kb_aligned")
        reason_str = f" [{' & '.join(reasons)}]" if reasons else ""
        logs.append(
            f"  {status:4s}  {info.filename} (PT_LOAD={len(aligns)}, min_p_align={min_align}, {zip_offset_info}){reason_str}"
        )

    if checked_64 == 0 and skipped_32 > 0 and not allow_32bit_only:
        failures += 1
        logs.append(
            f"  FAIL  {source_label}: found {skipped_32} 32-bit .so library(ies) and 0 64-bit ELF64 libraries "
            "(Google Play requires 64-bit ABIs; pass --allow-32bit-only only for legacy dev checks)."
        )

    summary = (
        f"[check-apk-16kb] {source_label}: checked {checked_64} ELF64 .so file(s) "
        f"(total .so={len(so_entries)}, 32-bit skipped={skipped_32}), failures={failures}."
    )
    logs.append(summary)
    return failures == 0, logs


def _build_synthetic_elf64(p_align: int) -> bytes:
    ehdr = bytearray(64)
    ehdr[0:4] = ELF_MAGIC
    ehdr[4] = ELFCLASS64
    ehdr[5] = ELFDATA2LSB
    ehdr[6] = 1
    struct.pack_into("<H", ehdr, 16, 3)
    struct.pack_into("<H", ehdr, 18, 183)
    struct.pack_into("<I", ehdr, 20, 1)
    struct.pack_into("<Q", ehdr, 32, 64)
    struct.pack_into("<H", ehdr, 52, 64)
    struct.pack_into("<H", ehdr, 54, 56)
    struct.pack_into("<H", ehdr, 56, 2)

    phdr1 = struct.pack("<IIQQQQQQ", PT_LOAD, 5, 0, 0, 0, 4096, 4096, p_align)
    phdr2 = struct.pack("<IIQQQQQQ", PT_LOAD, 6, 4096, p_align, p_align, 2048, 2048, p_align)
    return bytes(ehdr) + phdr1 + phdr2


def _build_synthetic_elf32() -> bytes:
    ehdr = bytearray(64)
    ehdr[0:4] = ELF_MAGIC
    ehdr[4] = 1  # ELFCLASS32
    ehdr[5] = ELFDATA2LSB
    ehdr[6] = 1
    return bytes(ehdr)


def _write_aligned_stored_entry(zf: zipfile.ZipFile, filename: str, payload: bytes, align: int = MIN_PAGE_ALIGN) -> None:
    """Write a ZIP_STORED entry whose local file data starts on an exact `align`-byte boundary."""
    cur_pos = zf.fp.tell()
    base_data_off = cur_pos + 30 + len(filename.encode("utf-8"))
    pad = (align - (base_data_off % align)) % align
    info = zipfile.ZipInfo(filename)
    info.compress_type = zipfile.ZIP_STORED
    if pad > 0:
        info.extra = b"\x00" * pad
    zf.writestr(info, payload)


def run_self_test() -> int:
    # Case 1: valid 16 KB ELF64 + 16 KB aligned uncompressed ZIP offset -> PASS
    buf_ok = io.BytesIO()
    with zipfile.ZipFile(buf_ok, "w", compression=zipfile.ZIP_STORED) as zf:
        _write_aligned_stored_entry(zf, "lib/arm64-v8a/libvalid.so", _build_synthetic_elf64(16384))
        _write_aligned_stored_entry(zf, "lib/x86_64/libvalid64k.so", _build_synthetic_elf64(65536))
    buf_ok.seek(0)
    with zipfile.ZipFile(buf_ok, "r") as zf:
        ok1, logs1 = check_apk_zip(zf, "self-test-pass.apk")

    # Case 2: 4 KB PT_LOAD -> FAIL
    buf_bad_elf = io.BytesIO()
    with zipfile.ZipFile(buf_bad_elf, "w", compression=zipfile.ZIP_STORED) as zf:
        _write_aligned_stored_entry(zf, "lib/arm64-v8a/liblegacy4k.so", _build_synthetic_elf64(4096))
    buf_bad_elf.seek(0)
    with zipfile.ZipFile(buf_bad_elf, "r") as zf:
        ok2, logs2 = check_apk_zip(zf, "self-test-fail-4k-elf.apk")

    # Case 3: 16 KB ELF64 but misaligned uncompressed ZIP local offset -> FAIL
    buf_bad_zip = io.BytesIO()
    with zipfile.ZipFile(buf_bad_zip, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("lib/arm64-v8a/libmisaligned_zip.so", _build_synthetic_elf64(16384))
    buf_bad_zip.seek(0)
    with zipfile.ZipFile(buf_bad_zip, "r") as zf:
        ok3, logs3 = check_apk_zip(zf, "self-test-fail-zip-offset.apk")

    # Case 4: 32-bit-only .so -> FAIL by default, PASS with --allow-32bit-only
    buf_32 = io.BytesIO()
    with zipfile.ZipFile(buf_32, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("lib/armeabi-v7a/libonly32.so", _build_synthetic_elf32())
    buf_32.seek(0)
    with zipfile.ZipFile(buf_32, "r") as zf:
        ok4_default, logs4a = check_apk_zip(zf, "self-test-32bit-only-default.apk")
        ok4_allowed, logs4b = check_apk_zip(zf, "self-test-32bit-only-allowed.apk", allow_32bit_only=True)

    for line in logs1 + logs2 + logs3 + logs4a + logs4b:
        print(line)

    if ok1 and (not ok2) and (not ok3) and (not ok4_default) and ok4_allowed:
        print("[check-apk-16kb] SELF-TEST PASS (16KB+ZIP aligned accepted; 4KB PT_LOAD, misaligned ZIP offset, and 32-bit-only rejected).")
        return 0
    print("[check-apk-16kb] SELF-TEST FAILED.", file=sys.stderr)
    return 1


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return run_self_test()

    allow_no_so = "--allow-no-so" in argv
    allow_32bit_only = "--allow-32bit-only" in argv
    paths = [arg for arg in argv if not arg.startswith("--")]
    if not paths:
        print(
            "Usage: python scripts/check-apk-16kb.py <apk-or-aab-path> [--allow-no-so] [--allow-32bit-only] | --self-test",
            file=sys.stderr,
        )
        return 2

    all_ok = True
    for raw_path in paths:
        apk_path = Path(raw_path)
        if not apk_path.is_file():
            print(f"[check-apk-16kb] ERROR: Archive not found: {apk_path}", file=sys.stderr)
            return 1
        is_aab = apk_path.suffix.lower() == ".aab"
        try:
            with zipfile.ZipFile(apk_path, "r") as zf:
                ok, logs = check_apk_zip(
                    zf,
                    str(apk_path),
                    allow_no_so=allow_no_so,
                    allow_32bit_only=allow_32bit_only,
                    is_aab=is_aab,
                )
        except zipfile.BadZipFile as exc:
            print(f"[check-apk-16kb] ERROR: Invalid archive {apk_path}: {exc}", file=sys.stderr)
            return 1
        for line in logs:
            print(line)
        if not ok:
            all_ok = False

    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
