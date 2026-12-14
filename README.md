# Allenamenti-app
## Confronto stagioni (intervals.icu)

`confronto_stagioni.py` scarica le uscite in bici di due periodi (di default
nov-dic 2025 e nov-dic 2026) e crea `confronto_stagioni.html` con ore e TSS
settimanali, CTL, tempo nelle zone, efficienza aerobica (EF) e decoupling.

```bash
pip install -r requirements.txt
python confronto_stagioni.py   # chiede la API key (o usa INTERVALS_API_KEY)
```

I periodi si cambiano in `PERIODI` in cima allo script. Se la stagione in corso
non è finita, tutti i periodi vengono tagliati allo stesso numero di giorni.
