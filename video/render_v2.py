#!/usr/bin/env python3
"""OrbitGuard demo video v2 — animated renderer.
Design: UI/UX Pro Max (Trust & Authority, dark slate #0F172A, gold #F59E0B,
violet #8B5CF6) pushed bolder: living aurora, orbit rings, particles.
Motion: GSAP timeline principles (labels per scene, stagger, power2/back
easing, overlaps) applied frame-by-frame. Scene 3: Anatomy isometric blocks.
Method: Finn reference-frame-first (render key frames, inspect, then full).
"""
import math, random, subprocess, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H, FPS = 1280, 720, 30
NAVY=(7,11,26); SLATE=(15,23,42); CARD=(24,32,54); LINE=(51,65,85)
WHITE=(248,250,252); MUTED=(148,163,184); GOLD=(245,158,11); GOLD2=(251,191,36)
VIOLET=(139,92,246); CYAN=(34,211,238); GREEN=(52,211,153); RED=(248,113,113)
FB="/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
FR="/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
FM="/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
_fonts={}
def font(sz,bold=True,mono=False):
    k=(sz,bold,mono)
    if k not in _fonts: _fonts[k]=ImageFont.truetype(FM if mono else (FB if bold else FR),sz)
    return _fonts[k]

def clamp(x,a=0,b=1): return max(a,min(b,x))
def ease(x): x=clamp(x); return 1-(1-x)**3            # power2.out-ish
def back(x,s=1.9): x=clamp(x); return 1+(s+1)*(x-1)**3+s*(x-1)**2
def seg(t,a,b): return ease((t-a)/(b-a)) if b>a else float(t>=a)
def lerp(a,b,x): return a+(b-a)*x
def mix(c1,c2,x): return tuple(int(lerp(a,b,x)) for a,b in zip(c1,c2))

# ---------- background sprites ----------
def glow_sprite(color,r):
    s=Image.new("RGBA",(r*2,r*2),(0,0,0,0)); d=ImageDraw.Draw(s)
    for i in range(r,0,-4):
        a=int(90*(1-i/r)**2)
        d.ellipse([r-i,r-i,r+i,r+i],fill=color+(a,))
    return s.filter(ImageFilter.GaussianBlur(30))
GLOWS=[(glow_sprite(VIOLET,340),.13,.25,900,260),(glow_sprite(CYAN,300),.09,.7,180,560),
       (glow_sprite(GOLD,260),.11,.45,1120,120),(glow_sprite((37,99,235),360),.07,.9,640,700)]
random.seed(42)
STARS=[(random.random()*W,random.random()*H,random.uniform(.6,2.2),random.random()*6.28) for _ in range(130)]
PARTS=[(random.random()*W,random.random()*H,random.uniform(6,22),random.choice([GOLD2,CYAN,VIOLET])) for _ in range(36)]

def background(img,t):
    d=ImageDraw.Draw(img,"RGBA")
    for y in range(0,H,4):
        d.rectangle([0,y,W,y+4],fill=mix(NAVY,(13,20,44),y/H)+(255,))
    for spr,sp,ph,cx,cy in GLOWS:
        x=cx+math.sin(t*sp+ph*6.28)*150-spr.width//2
        y=cy+math.cos(t*sp*.8+ph*6.28)*80-spr.height//2
        img.alpha_composite(spr,(int(x),int(y)))
    d=ImageDraw.Draw(img,"RGBA")
    for x,y,r,ph in STARS:
        a=int(90+120*abs(math.sin(t*1.4+ph)))
        d.ellipse([x-r,y-r,x+r,y+r],fill=(226,232,240,a))
    for x,y,sp,c in PARTS:  # rising orbit dust
        yy=(y-t*sp)%H; xx=x+math.sin(t*.7+y)*14
        d.ellipse([xx-2,yy-2,xx+2,yy+2],fill=c+(110,))
    # faint grid floor
    for i in range(9):
        yy=560+i*i*2.2
        d.line([0,yy,W,yy],fill=(56,189,248,7),width=1)

# ---------- primitives ----------
def rr(d,box,r,fill=None,outline=None,width=1):
    d.rounded_rectangle(box,radius=r,fill=fill,outline=outline,width=width)
def text(d,xy,s,sz,color=WHITE,bold=True,anchor="la",mono=False,alpha=255):
    d.text(xy,s,font=font(sz,bold,mono),fill=color+(alpha,),anchor=anchor)
def tw(d,s,sz,bold=True,mono=False): return d.textlength(s,font=font(sz,bold,mono))
def glass(img,box,r=20,fill=CARD,alpha=215,line=LINE):
    lay=Image.new("RGBA",(W,H),(0,0,0,0)); d=ImageDraw.Draw(lay)
    rr(d,box,r,fill=fill+(alpha,),outline=line+(160,),width=2)
    x0,y0,x1,y1=box
    d.line([x0+r,y0+1,x1-r,y0+1],fill=(255,255,255,70),width=2)
    img.alpha_composite(lay); return ImageDraw.Draw(img,"RGBA")
def chip(d,cx,cy,label,color,scale=1.0,alpha=255,sz=21):
    scale=max(.25,scale)
    f=font(max(8,int(sz*scale))); w=d.textlength(label,font=f)+44*scale; h=max(14,46*scale)
    rr(d,[cx-w/2,cy-h/2,cx+w/2,cy+h/2],max(2,int(h/2)-3),fill=color+(int(alpha*.16),),outline=color+(alpha,),width=2)
    d.text((cx,cy),label,font=f,fill=color+(alpha,),anchor="mm")
def shield(d,cx,cy,s,color=GOLD,alpha=255):
    pts=[(cx,cy-s),(cx+s*.82,cy-s*.62),(cx+s*.82,cy+s*.25),(cx,cy+s),(cx-s*.82,cy+s*.25),(cx-s*.82,cy-s*.62)]
    d.polygon(pts,fill=(15,23,42,alpha),outline=color+(alpha,),width=max(3,int(s*.09)))
    d.line([cx-s*.36,cy+s*.02,cx-s*.1,cy+s*.3],fill=GREEN+(alpha,),width=max(4,int(s*.13)))
    d.line([cx-s*.1,cy+s*.3,cx+s*.42,cy-s*.34],fill=GREEN+(alpha,),width=max(4,int(s*.13)))
def orbit_logo(img,cx,cy,s,t,alpha=255):
    d=ImageDraw.Draw(img,"RGBA")
    for k,(rx,ry,sp,col) in enumerate([(s*1.9,s*.62,.9,GOLD2),(s*2.25,s*.78,-.6,VIOLET),(s*1.55,s*.5,1.4,CYAN)]):
        tilt=-.42+k*.34
        pts=[]
        for i in range(73):
            a=i/72*6.283
            x,y=math.cos(a)*rx,math.sin(a)*ry
            pts.append((cx+x*math.cos(tilt)-y*math.sin(tilt),cy+x*math.sin(tilt)+y*math.cos(tilt)))
        d.line(pts,fill=col+(int(alpha*.55),),width=3)
        a=t*sp+k*2.1
        x,y=math.cos(a)*rx,math.sin(a)*ry
        px,py=cx+x*math.cos(tilt)-y*math.sin(tilt),cy+x*math.sin(tilt)+y*math.cos(tilt)
        d.ellipse([px-9,py-9,px+9,py+9],fill=col+(alpha,))
        d.ellipse([px-18,py-18,px+18,py+18],outline=col+(int(alpha*.4),),width=2)
    shield(d,cx,cy,s,alpha=alpha)
def kicker(d,lt,label):
    p=seg(lt,.05,.6); x=lerp(-30,72,p)
    d.rectangle([x,58,x+44,64],fill=GOLD+(255,))
    text(d,(x+58,46),label,22,GOLD2,alpha=int(255*p))
def title_words(d,lt,words,y=104,sz=57,x=72,color=WHITE,delay=.25):
    cx=x
    for i,(w,col) in enumerate(words):
        p=back((lt-delay-i*.13)/.55)
        if p>0:
            yy=y+(1-p)*46
            text(d,(cx,yy),w,sz,col or color,alpha=int(255*clamp(p)))
        cx+=tw(d,w,sz)+16
def footer(d,idx,t):
    text(d,(72,668),"ORBITGUARD",17,MUTED)
    text(d,(1208,668),"STELLAR TESTNET",17,MUTED,anchor="ra")
    for i in range(7):
        cx=640+(i-3)*30
        if i==idx: rr(d,[cx-14,674,cx+14,682],4,fill=GOLD+(255,))
        else: d.ellipse([cx-4,674,cx+4,682],fill=LINE+(255,))
def stamp(d,cx,cy,label,color,p,rot=-8):
    if p<=0: return
    s=lerp(2.4,1.0,ease(p)); a=int(255*clamp(p*1.6))
    lay=Image.new("RGBA",(420,150),(0,0,0,0)); ld=ImageDraw.Draw(lay)
    f=font(52); w=ld.textlength(label,font=f)+52
    rr(ld,[210-w/2,32,210+w/2,118],14,outline=color+(a,),width=6)
    ld.text((210,75),label,font=f,fill=color+(a,),anchor="mm")
    lay=lay.resize((int(420*s),int(150*s)),Image.LANCZOS).rotate(rot,expand=True,resample=Image.BICUBIC)
    d._image.alpha_composite(lay,(int(cx-lay.width/2),int(cy-lay.height/2)))
def coin(d,x,y,r,label,color,alpha=255):
    d.ellipse([x-r,y-r,x+r,y+r],fill=color+(alpha,),outline=(255,255,255,alpha),width=3)
    d.ellipse([x-r*.68,y-r*.68,x+r*.68,y+r*.68],outline=(15,23,42,alpha),width=2)
    text(d,(x,y),label,int(r*.95),(15,23,42),anchor="mm",alpha=alpha)

# ---------- scenes ----------
def s1(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"THE PROBLEM")
    title_words(d,lt,[("Your",None),("agent",GOLD2),("can",None),("spend",None)],y=100)
    title_words(d,lt,[("on",None),("its",None),("own.",None)],y=168,delay=.8)
    # wallet card with coins escaping
    p=seg(lt,1.2,2.0); bx=lerp(1400,760,p)
    d=glass(img,[bx,250,bx+420,520],24)
    text(d,(bx+36,282),"POCKET WALLET",20,MUTED)
    amt=max(0,1000-int(seg(lt,2.2,6.5)*640))
    text(d,(bx+36,318),f"${amt:,}",64,WHITE)
    text(d,(bx+36,402),"balance draining…",22,RED,False)
    rr(d,[bx+36,452,bx+384,474],11,fill=(30,41,59,255))
    rr(d,[bx+36,452,bx+36+348*(amt/1000),474],11,fill=RED+(255,))
    for i in range(7):
        ph=(lt*.55+i/7)%1
        if lt>2.0:
            x=bx+120+ph*430; y=300-math.sin(ph*3.14)*130+ (i%3)*36
            coin(d,x,y,26,"$",GOLD2,alpha=int(255*(1-ph*.7)))
    labels=[("AI AGENT",VIOLET),("YOUR KID",CYAN),("A TEAMMATE",GOLD2)]
    for i,(lab,col) in enumerate(labels):
        pp=back((lt-1.5-i*.35)/.5)
        if pp>0: chip(d,210,320+i*86,lab,col,scale=max(.01,pp))
    p2=back((lt-5.6)/.5)
    if p2>0:
        shake=math.sin(lt*40)*4*(1-clamp((lt-5.6)/.6))
        text(d,(72+shake,592),"Who stops them?",54,RED,alpha=int(255*clamp(p2)))

def s2(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"ORBITGUARD")
    orbit_logo(img,300,330,86,t)
    title_words(d,lt,[("A",None),("safe",GREEN),("pocket",None)],x=520,y=120,sz=54)
    title_words(d,lt,[("wallet",None),("on",None),("Stellar.",GOLD2)],x=520,y=186,sz=54,delay=.7)
    feats=[("Per-transaction limit",CYAN),("Daily limit per asset",VIOLET),
           ("Allowlist only",GREEN),("Owner approval + kill switch",GOLD2)]
    for i,(lab,col) in enumerate(feats):
        p=back((lt-1.6-i*.3)/.5)
        if p<=0: continue
        x=520+(1-clamp(p))*90; y=292+i*72
        d=glass(img,[x,y,x+640,y+58],16)
        d.ellipse([x+22,y+19,x+42,y+39],fill=col+(255,))
        text(d,(x+60,y+13),lab,27,WHITE,alpha=int(255*clamp(p)))
    # counters
    for i,(lab,lim,col) in enumerate([("XLM limit",10,CYAN),("USDC limit",20,GREEN)]):
        p=seg(lt,3.2+i*.4,5.2+i*.4); cx=190+i*220
        text(d,(cx,540),str(int(round(lim*p))),52,col,anchor="ma")
        text(d,(cx,604),lab,20,MUTED,anchor="ma")

def iso_block(d,cx,cy,w,h,depth,top,left,right,label,sub,alpha=255):
    dx,dy=depth,-depth*.55
    d.polygon([(cx-w/2,cy-h/2),(cx+w/2,cy-h/2),(cx+w/2+dx,cy-h/2+dy),(cx-w/2+dx,cy-h/2+dy)],fill=top+(alpha,))
    d.polygon([(cx+w/2,cy-h/2),(cx+w/2+dx,cy-h/2+dy),(cx+w/2+dx,cy+h/2+dy),(cx+w/2,cy+h/2)],fill=right+(alpha,))
    d.polygon([(cx-w/2,cy-h/2),(cx+w/2,cy-h/2),(cx+w/2,cy+h/2),(cx-w/2,cy+h/2)],fill=left+(alpha,),
              outline=(255,255,255,alpha),width=2)
    text(d,(cx,cy-26),label,30,WHITE,anchor="ma",alpha=alpha)
    text(d,(cx,cy+16),sub,19,(226,232,240),False,anchor="ma",alpha=alpha)

def s3(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"HOW IT WORKS")
    title_words(d,lt,[("Stellar",None),("multisig",GOLD2),("enforces",None),("it.",None)],y=96,sz=52)
    # base plate (anatomy)
    d.polygon([(120,560),(760,470),(1180,560),(540,652)],fill=(17,24,39,220),outline=LINE+(200,),width=2)
    for sx,sy in [(170,556),(1120,556),(640,630)]:
        d.ellipse([sx-6,sy-6,sx+6,sy+6],fill=MUTED+(255,))
    bob=lambda k: math.sin(t*1.6+k)*5
    iso_block(d,250,400+bob(0),210,150,44,(76,29,149),(49,46,129),(67,56,202),"AGENT","key weight 1")
    gate=seg(lt,3.4,4.0)-seg(lt,7.6,8.2)
    iso_block(d,640,378+bob(2),230,196,48,(146,64,14),(120,53,15),(180,83,9),"GUARD","co-signs if rules pass")
    # gate bars opening
    for i in range(4):
        gx=560+i*52; gy=300+gate*120
        d.rectangle([gx,gy,gx+16,gy+150],fill=GOLD2+(230,))
    iso_block(d,1030,400+bob(4),210,150,44,(8,145,178),(14,116,144),(21,94,117),"STELLAR","threshold 2")
    # coin journey agent -> guard -> stellar (two trips)
    for trip,(a,b) in enumerate([(2.2,6.4),(6.8,10.6)]):
        ph=clamp((lt-a)/(b-a))
        if 0<ph<1:
            if ph<.45: x=lerp(360,520,ease(ph/.45)); y=380-math.sin(ph/.45*3.14)*40
            elif ph<.6: x,y=560,360+math.sin(t*10)*3
            else: x=lerp(760,920,ease((ph-.6)/.4)); y=380-math.sin((ph-.6)/.4*3.14)*40
            for k in range(5):
                coin(d,x-k*26,y,24-k*3,"$",GOLD2,alpha=255-k*45)
    p=back((lt-4.6)/.5)
    if p>0: chip(d,640,196,"1 + 1 = 2  ·  agent alone can never pay",GREEN,scale=max(.01,p),sz=23)

def tx_card(img,lt,start,x,y,amount,asset,hashlabel,ok):
    p=back((lt-start)/.55)
    if p<=0: return
    xx=x+(1-clamp(p))*160; col=GREEN if ok else RED
    shake=0
    if not ok and lt>start+1.1: shake=math.sin(lt*46)*5*(1-clamp((lt-start-1.1)/.7))
    d=glass(img,[xx+shake,y,xx+shake+500,y+196],22)
    coin(d,xx+shake+64,y+66,34,"$" if asset=="USDC" else "X",GOLD2 if asset=="USDC" else CYAN)
    text(d,(xx+shake+122,y+34),f"{amount} {asset}",44,WHITE)
    text(d,(xx+shake+122,y+94),"allowlisted recipient" if ok else "over the limit",22,MUTED,False)
    text(d,(xx+shake+36,y+140),f"tx {hashlabel}",21,MUTED,mono=True)
    d=ImageDraw.Draw(img,"RGBA")
    stamp(d,xx+shake+414,y+58,"PAID" if ok else "DENIED",col,clamp((lt-start-1.05)/.45))

def s4(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"REAL TESTNET PROOF · XLM")
    title_words(d,lt,[("Paid",GREEN),("inside",None),("the",None),("rules.",None)],y=96,sz=52)
    title_words(d,lt,[("Denied",RED),("outside",None),("them.",None)],y=160,sz=52,delay=.7)
    tx_card(img,lt,1.8,90,300,"5","XLM","744cfe4e…",True)
    tx_card(img,lt,5.6,690,300,"50","XLM","limit is 10 · txBadAuth",False)
    p=seg(lt,8.6,9.4)
    if p>0: text(d,(640,580),"Rejected by the guard — and by the network itself.",30,GOLD2,anchor="ma",alpha=int(255*p))

def s5(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"REAL TESTNET PROOF · USDC")
    title_words(d,lt,[("Stablecoins",None),("too.",GREEN)],y=96,sz=52)
    title_words(d,lt,[("Budgets",None),("that",None),("can't",RED),("reset.",None)],y=160,sz=52,delay=.7)
    tx_card(img,lt,1.6,90,286,"5","USDC","3cd99b37…",True)
    tx_card(img,lt,4.6,690,286,"100","USDC","limit is 20",False)
    # ledger budget bar that survives restart
    p=seg(lt,7.2,8.0)
    if p>0:
        d=glass(img,[240,520,1040,624],20)
        text(d,(276,540),"Daily budget reconciled from the ledger",25,WHITE,alpha=int(255*p))
        rr(d,[276,584,1004,606],11,fill=(30,41,59,255))
        fill=seg(lt,7.6,9.2)
        rr(d,[276,584,276+728*fill*.56,606],11,fill=CYAN+(255,))
        # restart circular arrow
        a0=t*2.4
        d.arc([950,532,1004,586],start=math.degrees(a0),end=math.degrees(a0)+270,fill=GOLD2+(255,),width=6)

def s6(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA"); kicker(d,lt,"MCP · ONE GUARD FOR EVERY AGENT")
    title_words(d,lt,[("Every",None),("agent",GOLD2),("asks",None),("the",None),("same",None),("guard.",None)],y=92,sz=50)
    cx,cy=640,420
    agents=[("Claude",250,300,VIOLET),("Grok",250,540,CYAN),("ChatGPT",1030,300,GREEN),("Muse",1030,540,GOLD2)]
    for i,(lab,x,y,col) in enumerate(agents):
        p=seg(lt,.8+i*.3,1.6+i*.3)
        if p<=0: continue
        # pulsing line + travelling packet
        d.line([x,y,cx,cy],fill=col+(int(120*p),),width=3)
        ph=(t*.45+i*.25)%1
        px,py=lerp(x,cx,ph),lerp(y,cy,ph)
        d.ellipse([px-8,py-8,px+8,py+8],fill=col+(255,))
        pp=back((lt-.8-i*.3)/.5)
        chip(d,x,y,lab,col,scale=max(.01,pp),sz=27)
    orbit_logo(img,cx,cy,64,t)
    p=back((lt-5.4)/.5)
    if p>0: chip(d,640,636,"Agents request. Owners decide. Always.",GOLD2,scale=max(.01,p),sz=23)

def s7(img,lt,t):
    d=ImageDraw.Draw(img,"RGBA")
    p=seg(lt,0,.8)
    orbit_logo(img,640,268,92,t,alpha=int(255*p))
    title_words(d,lt,[("OrbitGuard",WHITE)],y=430,sz=76,x=640-tw(d,"OrbitGuard",76)/2,delay=.5)
    p2=seg(lt,1.6,2.4)
    text(d,(640,532),"For families, small teams, and AI agent owners.",32,(226,232,240),False,anchor="ma",alpha=int(255*p2))
    for i,lab in enumerate(["FAMILIES","SMALL TEAMS","AGENT OWNERS"]):
        pp=back((lt-2.6-i*.3)/.5)
        if pp>0: chip(d,400+i*240,612,lab,[CYAN,VIOLET,GOLD2][i],scale=max(.01,pp),sz=20)
    pp=1+math.sin(t*3)*.04
    if lt>4.2: chip(d,640,96,"LIVE ON STELLAR TESTNET",GREEN,scale=pp,sz=21)

SCENES=[s1,s2,s3,s4,s5,s6,s7]
DURS=[9.8,13.48,11.64,12.04,10.64,13.08,9.68]  # narration lengths
GAP=.55; PAD=.6
STARTS=[]; _acc=PAD
for d_ in DURS: STARTS.append(_acc); _acc+=d_+GAP
TOTAL=_acc-PAD+.9

def frame(t):
    img=Image.new("RGBA",(W,H),NAVY+(255,))
    background(img,t)
    idx=0
    for i,st in enumerate(STARTS):
        if t>=st-.35: idx=i
    # crossfade: draw previous scene fading under during first .35s
    lt=t-STARTS[idx]
    if idx>0 and lt<.35:
        prev=Image.new("RGBA",(W,H),(0,0,0,0))
        SCENES[idx-1](prev,DURS[idx-1]+GAP+lt,t)
        prev.putalpha(prev.getchannel("A").point(lambda a:int(a*(1-lt/.35))))
        img.alpha_composite(prev)
    lay=Image.new("RGBA",(W,H),(0,0,0,0))
    SCENES[idx](lay,max(0,lt),t)
    if lt<.35: lay.putalpha(lay.getchannel("A").point(lambda a:int(a*clamp(lt/.35))))
    # gentle zoom-in per scene (camera push)
    z=1+.025*clamp(lt/max(DURS[idx],1))
    if z>1.001:
        lay=lay.resize((int(W*z),int(H*z)),Image.BILINEAR).crop(((int(W*z)-W)//2,(int(H*z)-H)//2,(int(W*z)+W)//2,(int(H*z)+H)//2))
    img.alpha_composite(lay)
    d=ImageDraw.Draw(img,"RGBA"); footer(d,idx,t)
    # global fade in/out
    fade=min(clamp(t/.5),clamp((TOTAL-t)/.7))
    if fade<1:
        black=Image.new("RGBA",(W,H),(0,0,0,int(255*(1-fade))))
        img.alpha_composite(black)
    return img.convert("RGB")

if __name__=="__main__":
    mode=sys.argv[1] if len(sys.argv)>1 else "keys"
    if mode=="keys":
        import os; os.makedirs("/tmp/ogv2/keys",exist_ok=True)
        for i,st in enumerate(STARTS):
            for j,off in enumerate([2.0,DURS[i]*.62]):
                frame(st+off).save(f"/tmp/ogv2/keys/s{i+1}_{j}.png")
        print("key frames done, total",round(TOTAL,2))
    elif mode=="render":
        a=int(sys.argv[2]); b=int(sys.argv[3]); out=sys.argv[4]
        proc=subprocess.Popen(["ffmpeg","-y","-v","error","-f","rawvideo","-pix_fmt","rgb24",
            "-s",f"{W}x{H}","-r",str(FPS),"-i","-","-c:v","libx264","-pix_fmt","yuv420p",
            "-crf","19","-preset","medium",out],stdin=subprocess.PIPE)
        n=b
        for f in range(a,b):
            proc.stdin.write(frame(f/FPS).tobytes())
            if f%300==0: print(f,"/",n,flush=True)
        proc.stdin.close(); proc.wait(); print("rendered",n,"frames")
