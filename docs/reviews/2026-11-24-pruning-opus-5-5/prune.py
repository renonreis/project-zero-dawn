# prune.py <units.tsv> <zd repo> <out dir>: writes skills/, agents/, RULES.md at 041294c minus every exercised unit
import csv,sys,subprocess,os,re,collections
tsv,zd,out=sys.argv[1:4]
cut=collections.defaultdict(set)
for r in csv.reader(open(tsv),delimiter='\t'):
    if len(r)<3 or r[2]!='exercised': continue
    p,rng=r[0].rsplit(':',1); a,b=map(int,rng.split('-')); cut[p].update(range(a,b+1))
os.makedirs(out,exist_ok=True)
subprocess.run(f"git -C {zd} archive 041294c skills agents | tar -x -C {out}",shell=True,check=True)
subprocess.run(f"git -C {zd} show 041294c:global/RULES.md > {out}/RULES.md",shell=True,check=True)
for p,lines in cut.items():
    f=os.path.join(out,'RULES.md' if p=='global/RULES.md' else p)
    src=open(f).read().split('\n')
    kept=[l for i,l in enumerate(src,1) if i not in lines]
    txt=re.sub(r'\n{3,}','\n\n','\n'.join(kept))
    open(f,'w').write(txt)
    print(p,len(lines),'lines cut')
