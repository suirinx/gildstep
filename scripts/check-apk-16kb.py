#!/usr/bin/env python3
"""Verify Android APK 64-bit native libraries satisfy 16 KB ELF page alignment.

Inspects every ELF64 `.so` inside an APK (`lib/arm64-v8a/*.so`, `lib/x86_64/*.so`,
and any other 64-bit ABI folder) and asserts that every `PT_LOAD` program header
declares `p_align >= 16384` (0x4000) and a power-of-two alignment.

Usage:
  python scripts/check-apk-16kb.py <path-to-apk> [--allow-no-so]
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

    # ELF64 header fields: e_phoff (offset 32, uint64), e_phentsize (offset 54, uint16), e_phnum (offset 56, uint16)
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
        # Elf64_Phdr: p_type (u32), p_flags (u32), p_offset (u64), p_vaddr (u64),
        #             p_paddr (u64), p_filesz (u64), p_memsz (u64), p_align (u64)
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


def check_apk_zip(zf: zipfile.ZipFile, source_label: str, allow_no_so: bool = False) -> tuple[bool, list[str]]:
    so_entries = [info for info in zf.infolist() if info.filename.startswith("lib/") and info.filename.endswith(".so")]
    logs: list[str] = []

    if not so_entries:
        msg = f"[check-apk-16kb] {source_label}: 0 native .so libraries found."
        logs.append(msg)
        return (True if allow_no_so else True, logs)

    failures = 0
    checked_64 = 0

    for info in sorted(so_entries, key=lambda item: item.filename):
        parts = info.filename.split("/")
        abi = parts[1] if len(parts) >= 3 else "unknown"
        data = zf.read(info)

        if len(data) < 64 or data[:4] != ELF_MAGIC:
            failures += 1
            logs.append(f"  FAIL  {info.filename}: invalid ELF header")
            continue

        ei_class = data[4]
        if ei_class != ELFCLASS64:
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
        valid = all(a >= MIN_PAGE_ALIGN and is_power_of_two(a) for a in aligns)
        status = "PASS" if valid else "FAIL"
        if not valid:
            failures += 1
        logs.append(
            f"  {status:4s}  {info.filename} (PT_LOAD={len(aligns)}, min_p_align={min_align}, zip_stored={info.compress_type == zipfile.ZIP_STORED})"
        )

    summary = (
        f"[check-apk-16kb] {source_label}: checked {checked_64} ELF64 .so file(s) "
        f"(total .so={len(so_entries)}), failures={failures}."
    )
    logs.append(summary)
    return failures == 0, logs


def _build_synthetic_elf64(p_align: int) -> bytes:
    ehdr = bytearray(64)
    ehdr[0:4] = ELF_MAGIC
    ehdr[4] = ELFCLASS64
    ehdr[5] = ELFDATA2LSB
    ehdr[6] = 1  # EV_CURRENT
    struct.pack_into("<H", ehdr, 16, 3)   # ET_DYN
    struct.pack_into("<H", ehdr, 18, 183) # EM_AARCH64
    struct.pack_into("<I", ehdr, 20, 1)   # EV_CURRENT
    struct.pack_into("<Q", ehdr, 32, 64)  # e_phoff
    struct.pack_into("<H", ehdr, 52, 64)  # e_ehsize
    struct.pack_into("<H", ehdr, 54, 56)  # e_phentsize
    struct.pack_into("<H", ehdr, 56, 2)   # e_phnum

    phdr1 = struct.pack("<IIQQQQQQ", PT_LOAD, 5, 0, 0, 0, 4096, 4096, p_align)
    phdr2 = struct.pack("<IIQQQQQQ", PT_LOAD, 6, 4096, p_align, p_align, 2048, 2048, p_align)
    return bytes(ehdr) + phdr1 + phdr2


def run_self_test() -> int:
    # Case 1: valid 16 KB aligned ELF64 should pass
    buf_ok = io.BytesIO()
    with zipfile.ZipFile(buf_ok, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("lib/arm64-v8a/libvalid.so", _build_synthetic_elf64(16384))
        zf.writestr("lib/x86_64/libvalid64k.so", _build_synthetic_elf64(65536))
    buf_ok.seek(0)
    with zipfile.ZipFile(buf_ok, "r") as zf:
        ok1, logs1 = check_apk_zip(zf, "self-test-pass.apk")

    # Case 2: 4 KB aligned ELF64 must fail
    buf_bad = io.BytesIO()
    with zipfile.ZipFile(buf_bad, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("lib/arm64-v8a/liblegacy4k.so", _build_synthetic_elf64(4096))
    buf_bad.seek(0)
    with zipfile.ZipFile(buf_bad, "r") as zf:
        ok2, logs2 = check_apk_zip(zf, "self-test-fail.apk")

    for line in logs1 + logs2:
        print(line)

    if ok1 and not ok2:
        print("[check-apk-16kb] SELF-TEST PASS (16KB accepted, 4KB rejected).")
        return 0
    print("[check-apk-16kb] SELF-TEST FAILED.", file=sys.stderr)
    return 1


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return run_self_test()

    allow_no_so = "--allow-no-so" in argv
    paths = [arg for arg in argv if not arg.startswith("--")]
    if not paths:
        print("Usage: python scripts/check-apk-16kb.py <apk-path> [--allow-no-so] | --self-test", file=sys.stderr)
        return 2

    all_ok = True
    for raw_path in paths:
        apk_path = Path(raw_path)
        if not apk_path.is_file():
            print(f"[check-apk-16kb] ERROR: APK file not found: {apk_path}", file=sys.stderr)
            return 1
        try:
            with zipfile.ZipFile(apk_path, "r") as zf:
                ok, logs = check_apk_zip(zf, str(apk_path), allow_no_so=allow_no_so)
        except zipfile.BadZipFile as exc:
            print(f"[check-apk-16kb] ERROR: Invalid APK archive {apk_path}: {exc}", file=sys.stderr)
            return 1
        for line in logs:
            print(line)
        if not ok:
            all_ok = False

    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
