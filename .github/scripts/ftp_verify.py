#!/usr/bin/env python3
"""Check every uploaded file's size on the FTP server and re-upload any that differ.
Images only need a non-empty copy, because the host re-encodes them.

Plain FTP only (ftplib): SIZE per file, STOR for repairs. No directory listings,
which this host times out on.

Usage: ftp_verify.py FILE_LIST
Env:   FTP_SERVER (host or host:port), FTP_USER, FTP_PASS,
       REMOTE_DIR (for example /htdocs), SOURCE_DIR (default .)
"""
import ftplib
import os
import re
import sys
import time

# The host re-encodes images on upload, so their stored size never matches the repository.
# For these files the check is only that the server copy exists and is not empty.
IMAGE_EXT = ('.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico')

PROTECTED = re.compile(r'^(\.git|\.github|docs|api|storage|public/artwork)(/|$)|(^|/)\.git(/|$)|^/|\.\.')
SOURCE = os.environ.get('SOURCE_DIR', '.')
REMOTE = os.environ['REMOTE_DIR'].rstrip('/')


def connect():
    # Accept "host", "host:port", or the same with an ftp:// prefix or trailing slash.
    server = re.sub(r'^[a-z]+://', '', os.environ['FTP_SERVER'].strip()).rstrip('/')
    host, _, port = server.partition(':')
    ftp = ftplib.FTP()
    ftp.connect(host, int(port or 21), timeout=60)
    ftp.login(os.environ['FTP_USER'], os.environ['FTP_PASS'])
    ftp.set_pasv(True)
    ftp.voidcmd('TYPE I')
    return ftp


def remote_path(rel):
    return f'{REMOTE}/{rel}'


def remote_size(ftp, rel):
    try:
        return ftp.size(remote_path(rel))
    except ftplib.all_errors:
        return None


def upload(ftp, rel):
    parts = os.path.dirname(rel).split('/') if os.path.dirname(rel) else []
    path = REMOTE
    for part in parts:
        path += '/' + part
        try:
            ftp.mkd(path)
        except ftplib.all_errors:
            pass  # already exists
    with open(os.path.join(SOURCE, rel), 'rb') as fh:
        ftp.storbinary('STOR ' + remote_path(rel), fh, blocksize=65536)


def main():
    with open(sys.argv[1]) as fh:
        files = [line.strip() for line in fh if line.strip()]
    for rel in files:
        if PROTECTED.search(rel):
            sys.exit(f'Refusing protected path: {rel}')

    pending = files
    for attempt in range(1, 4):
        ftp = connect()
        bad = []
        for rel in pending:
            local = os.path.getsize(os.path.join(SOURCE, rel))
            remote = remote_size(ftp, rel)
            if rel.lower().endswith(IMAGE_EXT):
                ok = remote is not None and remote > 0
                expect = 'a non-empty copy'
            else:
                ok = remote == local
                expect = f'{local} bytes'
            if not ok:
                shown = remote if remote is not None else 'unknown'
                print(f'::warning::{rel}: expected {expect}, server {shown}')
                bad.append(rel)
        print(f'Check {attempt}: {len(bad)} of {len(pending)} files differ.')
        if not bad:
            ftp.quit()
            print(f'Verification passed: all {len(files)} files match the repository by size.')
            return 0
        for rel in bad:
            try:
                upload(ftp, rel)
            except ftplib.all_errors as err:
                print(f'::warning::Upload of {rel} failed: {err}')
        ftp.quit()
        pending = bad
        if attempt < 3:
            time.sleep(20)
    print('::error::Verification failed: some files are still missing or the wrong size.')
    return 1


if __name__ == '__main__':
    sys.exit(main())
