"""Колір стіни за фотографією будинку: без нейромереж, лише колір, місце в кадрі й фактура.

1. Небо — гладкі світлі або блакитні ділянки, зв'язані з верхнім краєм; зелень, темні вікна й сіра дорога знизу
   відкидаються.
2. Решта пікселів (центр кадру важить більше) ділиться на групи за відтінком; яскравість важить менше, бо одна й та
   сама стіна на сонці й у тіні має різну яскравість.
3. Стіна — найвагоміша група; фарба береться з її освітленої частини.

Повертає колір і впевненість 0…1: частку кадру, яку займає ця група, з поправкою на те, наскільки вона переважає інші.
"""
from __future__ import annotations

import numpy as np
from PIL import Image
from scipy import ndimage

SIDE = 160
MIN_SURE = 0.1


def to_lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.float32) / 255
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]], np.float32)
    f = np.cbrt(np.maximum(xyz / np.array([0.95047, 1.0, 1.08883], np.float32), 0.008856))
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def to_rgb(lab) -> tuple[int, int, int]:
    L, a, b = (float(v) for v in lab)
    fy = (L + 16) / 116
    f = np.array([fy + a / 500, fy, fy - b / 200])
    xyz = np.where(f > 0.2069, f ** 3, (f - 16 / 116) / 7.787) * np.array([0.95047, 1.0, 1.08883])
    c = np.array([[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.2040, 1.0570]]) @ xyz
    c = np.clip(np.where(c > 0.0031308, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055, 12.92 * c), 0, 1)
    return tuple(int(round(v * 255)) for v in c)


def _sky(L, a, b, rough):
    smooth = rough < 3.2
    cand = smooth & (((b < -5) & (L > 30)) | ((L > 76) & (np.hypot(a, b) < 9)) | ((L > 55) & (np.hypot(a, b) < 5) & (rough < 1.6)))
    lab, n = ndimage.label(cand)
    if not n:
        return np.zeros_like(cand)
    top = np.unique(lab[: max(2, L.shape[0] // 25)])
    sky = np.isin(lab, top[top > 0])
    # блакить між гілками й дротами не зв'язана з краєм; у верхній половині кадру це теж небо
    upper = np.arange(L.shape[0])[:, None] < L.shape[0] * 0.6
    if (sky & (b < -5)).sum() > 0.02 * sky.size:
        sky |= upper & (b < np.median(b[sky]) * 0.45)
    # хмарне небо крізь голі гілки: той самий тон, що й у гладкій частині неба
    if sky.sum() > 0.03 * sky.size:
        ref = [np.median(v[sky]) for v in (L, a, b)]
        sky |= upper & (((L - ref[0]) * 0.5) ** 2 + (a - ref[1]) ** 2 + (b - ref[2]) ** 2 < 4.5 ** 2)
    return ndimage.binary_dilation(sky, iterations=2)


def _groups(x, w, k=6, steps=16):
    """Зважений k-середніх; початкові центри — за розподілом, без випадковості."""
    order = np.argsort(x[:, 1] + x[:, 2])
    cw = np.cumsum(w[order]) / w.sum()
    c = np.array([x[order[min(np.searchsorted(cw, (i + 0.5) / k), len(x) - 1)]] for i in range(k)])
    for _ in range(steps):
        g = ((x[:, None] - c[None]) ** 2).sum(-1).argmin(1)
        for i in range(k):
            m = g == i
            if m.any():
                c[i] = np.average(x[m], axis=0, weights=w[m])
    return g, c


def measure(im: Image.Image) -> tuple[tuple[int, int, int], float] | None:
    """(колір стіни, впевненість) або None: ніч, чорно-біле фото, стіни майже не видно."""
    im = im.convert("RGB")
    im.thumbnail((SIDE, SIDE))
    lab = to_lab(np.asarray(im))
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    C = np.hypot(a, b)
    if L.mean() < 26 or np.percentile(C, 95) < 4.5:
        return None
    rough = np.sqrt(np.maximum(ndimage.uniform_filter(L * L, 5) - ndimage.uniform_filter(L, 5) ** 2, 0))
    h, w = L.shape
    y, x = np.mgrid[0:h, 0:w]
    y, x = (y + 0.5) / h, (x + 0.5) / w
    use = ~_sky(L, a, b, rough) & (L > 30)
    hue = np.degrees(np.arctan2(b, a))
    soft = ndimage.uniform_filter(rough, 7)
    green = (C > 9) & (hue > 100) & ((soft > 6.5) | ((hue < 132) & ((soft > 4.2) | (y > 0.6))))
    use &= ~((y > 0.78) & (C < 8))                                       # дорога, тротуар, сніг
    weight = np.exp(-((x - 0.5) / 0.30) ** 2 - ((y - 0.47) / 0.30) ** 2)
    # спершу без зелені, авто, прапорів і реклами; якщо стіни не лишилося, яскравою чи м'ятною є вона сама
    for skip in (green & (hue < 178) | ((C > 42) & (L < 80)), green & (hue < 142)):
        if (weight * (use & ~skip)).sum() >= 0.2 * weight.sum():
            use &= ~skip
            break
    else:
        return None
    p, wt = lab[use], weight[use]
    g, c = _groups(np.c_[p[:, 0] * 0.35, p[:, 1] * 1.5, p[:, 2] * 1.2], wt)
    share = np.array([wt[g == i].sum() for i in range(len(c))])
    # сусідні групи одного відтінку — одна стіна: на сонці й у тіні
    d = np.sqrt((((c[:, None, 1:] - c[None, :, 1:]) / [1.5, 1.2]) ** 2).sum(-1))
    joint = np.array([share[d[i] < 6.0].sum() for i in range(len(c))])
    chroma = np.hypot(c[:, 1] / 1.5, c[:, 2] / 1.2)                      # пофарбована стіна помітніша за сірі наличники й скло
    shade = np.where((c[:, 2] / 1.2 < -3) & (np.degrees(np.arctan2(c[:, 2] / 1.2, c[:, 1] / 1.5)) < 0), 0.6, 1.0)   # синюваті скло й тінь
    best = int((joint * shade * (1 + 1.1 * np.minimum(chroma, 22) / 22)).argmax())
    own = np.isin(g, np.flatnonzero((d[best] < 6.0) & (chroma >= chroma[best] - 1.5)))      # сірі деталі фарбу не розбавляють
    light = own & (p[:, 0] >= np.percentile(p[own, 0], 45))
    col = np.average(p[light], axis=0, weights=wt[light])
    # насиченість — за верхньою чвертю: середнє розбавляють тіні, шви й білі наличники
    base = float(np.hypot(col[1], col[2]))
    if base > 3:
        along = (p[light, 1] * col[1] + p[light, 2] * col[2]) / base
        col[1:] *= min(float(np.percentile(along, 72)) / base, 1.5)
    return to_rgb(col), float(joint[best] / weight.sum())


def paint(rgb) -> tuple[int, int, int]:
    """Колір на фото → фарба для моделі: світло кадру прибрано, крайнощі стиснуто (модель освітлює стіну сама)."""
    L, a, b = (float(v) for v in to_lab(np.array(rgb, np.uint8).reshape(1, 1, 3))[0, 0])
    C = float(np.hypot(a, b))
    if b < 0:                                                            # синява від неба: білий тиньк у тіні лишається теплим білим,
        t = min(1.0, C / 14) ** 2                                        # справді блакитна стіна — блакитною
        a, b = a * t, b * t * 0.8 + 4 * (1 - t)
    elif C < 4:
        b = max(b, 3.0)
    k = min(1.1, 34 / max(C, 1e-3))
    return to_rgb((np.clip(38 + 0.56 * L, 46, 86), a * k, b * k))
