"""Resolve only uniquely constrained sparse gene indices in audited RDS windows."""

import numpy as np


def checked(condition, message):
    if not condition:
        raise ValueError(message)


def recover_i(data, marks, n_genes, pointers, offset, first_col, end_col):
    """Check a fully covered interval of an XDR dgCMatrix i slot.
    data: aligned bytes inflated with all-zero history, shape (n,4) uint8.
    marks: initial history index+1 for each unresolved byte, other bytes 0.
    offset: absolute nonzero position of the first decoded index.
    """
    checked(data.shape == marks.shape and data.shape[1] == 4, "shape mismatch")
    checked(0 < n_genes <= 65536, "unsupported gene count")
    checked(not data[:, :2].any(), "nonzero upper gene bytes")
    known = np.full(32769, -1, dtype=np.int32)
    known[0] = 0
    known[marks[:, 0]] = 0
    known[marks[:, 1]] = 0
    begin = pointers[first_col] - offset
    end = pointers[end_col] - offset
    checked(0 <= begin < end <= len(data), "target outside i range")
    b = data[begin:end]
    m = marks[begin:end]
    local = pointers[first_col : end_col + 1] - pointers[first_col]
    for _ in range(20):
        unresolved = np.flatnonzero((known[m[:, 2]] < 0) | (known[m[:, 3]] < 0))
        idx = b.view(">u4").ravel().astype(np.int32)
        for k, weight in [(2, 256), (3, 1)]:
            idx += np.maximum(known[m[:, k]], 0) * weight
        if not len(unresolved):
            break
        missing = np.zeros(len(idx), bool)
        missing[unresolved] = True
        ids = np.unique(m[unresolved, 2:])
        ids = ids[known[ids] < 0]
        possible = {int(i): np.ones(256, dtype=bool) for i in ids}
        for i in unresolved:
            col = np.searchsorted(local, i, side="right") - 1
            left = local[col]
            right = local[col + 1]
            l = r = i
            while l > left and missing[l - 1]:
                l -= 1
            while r + 1 < right and missing[r + 1]:
                r += 1
            low = (idx[l - 1] + 1 if l > left else 0) + (i - l)
            high = (idx[r + 1] - 1 if r + 1 < right else n_genes - 1) - (r - i)
            checked(low <= high, "inconsistent gene order")
            for k, weight in [(2, 256), (3, 1)]:
                tag = int(m[i, k])
                if known[tag] >= 0:
                    continue
                otherwt = 1 if k == 2 else 256
                othermax = 0 if known[m[i, 5 - k]] >= 0 else 255 * otherwt
                candidates = idx[i] + np.arange(256) * weight
                possible[tag] &= (candidates <= high) & (candidates + othermax >= low)
        resolved = False
        for tag, domain in possible.items():
            candidates = np.flatnonzero(domain)
            checked(len(candidates), "inconsistent dictionary")
            if len(candidates) == 1:
                known[tag] = int(candidates[0])
                resolved = True
        checked(resolved, "unresolved RDS gene indices")
    checked(not len(unresolved), "unresolved index")
    checked(idx.min() >= 0 and idx.max() < n_genes, "gene out of range")
    checked(
        np.array_equal(np.flatnonzero(idx[1:] <= idx[:-1]) + 1, local[1:-1]),
        "gene resets disagree with nFeature_RNA",
    )
    return idx
