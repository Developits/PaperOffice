#!/usr/bin/env python3
"""Read-only local daily CVD/CLD age check; not signature verification or AV readiness."""
import argparse
import json
import os
import re
import stat
import time

WARNING_SECONDS = 2 * 86400
EXPIRY_SECONDS = 7 * 86400
EXIT_CODES = {'fresh': 0, 'warning': 1, 'expired': 2, 'invalid': 3}


def read_signature_header(path):
    # Nonblocking/no-follow prevents special files or symlinks from stalling this check.
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('not a regular file')
        return os.read(fd, 512)
    finally:
        os.close(fd)


def classify_signature(path, *, now=None):
    now = time.time() if now is None else now
    try:
        header = read_signature_header(path)
        if len(header) == 512 and header[-1:] not in (b' ', b'\n', b'\r', b'\t'):
            raise ValueError('unterminated header')
        fields = header.decode('ascii').strip().split(':')
        if len(fields) != 9 or fields[0] != 'ClamAV-VDB' or not all(fields):
            raise ValueError('malformed header')
        if (not all(re.fullmatch(r'[0-9]+', value) for value in fields[2:5])
                or not re.fullmatch(r'[0-9a-fA-F]{32}', fields[5])):
            raise ValueError('malformed metadata')
        if not fields[8].isascii() or not fields[8].isdecimal():
            raise ValueError('malformed epoch')
        epoch = int(fields[8])
        age = now - epoch
        if epoch <= 0 or age < 0:
            raise ValueError('invalid epoch')
        state = 'expired' if age > EXPIRY_SECONDS else 'warning' if age >= WARNING_SECONDS else 'fresh'
        return {'state': state, 'age_seconds': int(age), 'warning_seconds': WARNING_SECONDS,
                'expiry_seconds': EXPIRY_SECONDS}
    except (OSError, ValueError, OverflowError):
        return {'state': 'invalid', 'reason': 'missing_unreadable_or_invalid_header'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('header', help='Explicit daily.cld or daily.cvd from the mounted scanner snapshot')
    args = parser.parse_args()
    health = classify_signature(args.header)
    print(json.dumps(health, sort_keys=True))
    return EXIT_CODES[health['state']]


if __name__ == '__main__':
    raise SystemExit(main())
