#!/usr/bin/env python3
"""Render Trade Toolsmith vertical video ads. Truth-locked copy only."""
import os, subprocess, textwrap, hashlib
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.abspath(__file__))
W,H = 1080,1920
NAVY=(7,27,45); NAVY2=(11,43,68); ORANGE=(255,122,26); GREEN=(34,197,94)
WHITE=(255,255,255); MUTED=(190,205,220); CARD=(255,255,255); INK=(11,27,43)
B="/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
R="/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
def font(p,s): return ImageFont.truetype(p,s)
def wrap(d,text,f,maxw):
    words=text.split(); lines=[]; cur=""
    for w in words:
        t=(cur+" "+w).strip()
        if d.textlength(t,font=f)<=maxw: cur=t
        else: lines.append(cur); cur=w
    if cur: lines.append(cur)
    return lines
def draw_text(d,x,y,text,f,fill,maxw,lh=1.12,align="left"):
    for line in wrap(d,text,f,maxw):
        xx=x if align=="left" else x+(maxw-d.textlength(line,font=f))/2
        d.text((xx,y),line,font=f,fill=fill); y+=int(f.size*lh)
    return y
def rr(d,box,r,fill,outline=None,width=1):
    d.rounded_rectangle(box,radius=r,fill=fill,outline=outline,width=width)
def check(d,x,y,s=54):
    d.ellipse([x,y,x+s,y+s],fill=GREEN)
    d.line([(x+s*.28,y+s*.52),(x+s*.44,y+s*.68),(x+s*.74,y+s*.32)],fill=WHITE,width=7,joint="curve")

def base(kicker):
    img=Image.new("RGB",(W,H),NAVY); d=ImageDraw.Draw(img,"RGBA")
    for y in range(H):
        t=y/H; c=tuple(int(NAVY[i]+(NAVY2[i]-NAVY[i])*t) for i in range(3))
        d.line([(0,y),(W,y)],fill=c)
    # glow
    glow=Image.new("RGBA",(W,H),(0,0,0,0)); gd=ImageDraw.Draw(glow)
    gd.ellipse([520,-420,1420,480],fill=(255,122,26,70))
    gd.ellipse([-520,1250,380,2150],fill=(34,197,94,45))
    img=Image.alpha_composite(img.convert("RGBA"),glow.filter(ImageFilter.GaussianBlur(120)))
    d=ImageDraw.Draw(img,"RGBA")
    # logo mark
    rr(d,[72,72,150,150],20,ORANGE)
    d.text((94,82),"T",font=font(B,52),fill=WHITE)
    d.text((168,88),"Trade Toolsmith",font=font(B,42),fill=WHITE)
    d.text((72,190),kicker.upper(),font=font(B,30),fill=(255,183,138))
    return img,d

def phone_card(d,x,y,w,shop,caller,job,urgency="Emergency"):
    h=560; rr(d,[x,y,x+w,y+h],44,CARD)
    rr(d,[x+36,y+36,x+250,y+92],28,(254,226,226))
    d.text((x+58,y+48),urgency.upper(),font=font(B,28),fill=(185,28,28))
    d.text((x+36,y+122),caller,font=font(B,54),fill=INK)
    yy=draw_text(d,x+36,y+196,job,font(R,40),(71,85,105),w-72,1.18)
    d.line([(x+36,yy+24),(x+w-36,yy+24)],fill=(226,232,240),width=3)
    check(d,x+36,yy+58,50)
    d.text((x+104,yy+62),"Lead captured",font=font(B,38),fill=INK)
    check(d,x+36,yy+130,50)
    d.text((x+104,yy+134),"Saved to your Lead Board",font=font(B,38),fill=INK)
    rr(d,[x+36,y+h-104,x+w-36,y+h-36],34,ORANGE)
    t="Call back"; d.text((x+(w-d.textlength(t,font=font(B,40)))/2,y+h-94),t,font=font(B,40),fill=WHITE)
    return y+h

def checks_card(d,x,y,w,items):
    h=120+len(items)*104; rr(d,[x,y,x+w,y+h],44,CARD)
    yy=y+52
    for it in items:
        check(d,x+44,yy,56)
        draw_text(d,x+126,yy+2,it,font(B,42),INK,w-180,1.1)
        yy+=104
    return y+h

def offer_card(d,x,y,w):
    h=620; rr(d,[x,y,x+w,y+h],48,CARD)
    d.text((x+48,y+44),"FOUNDING SHOPS",font=font(B,30),fill=ORANGE)
    d.text((x+48,y+96),"$0 today",font=font(B,96),fill=INK)
    yy=draw_text(d,x+48,y+220,"$0 for 30 days after activation. Then $197/month, locked as long as you stay.",font(R,42),(71,85,105),w-96,1.2)
    yy+=28
    for it in ["No setup fee","Keep your number","Hear a test call before a card"]:
        check(d,x+48,yy,48); d.text((x+116,yy+2),it,font=font(B,38),fill=INK); yy+=76
    return y+h

def scene(spec):
    img,d=base(spec.get("kicker","AI receptionist for the trades"))
    y=270
    y=draw_text(d,72,y,spec["headline"],font(B,spec.get("hsize",92)),WHITE,936,1.05)
    y+=28
    if spec.get("sub"):
        y=draw_text(d,72,y,spec["sub"],font(R,44),MUTED,936,1.22); y+=44
    kind=spec.get("card")
    if kind=="phone":
        phone_card(d,72,max(y,760),936,**spec["phone"])
    elif kind=="checks":
        checks_card(d,72,max(y,780),936,spec["items"])
    elif kind=="offer":
        offer_card(d,72,max(y,700),936)
    elif kind=="founder":
        p=os.path.join(ROOT,"..","creatives","founder.jpg")
        ph=Image.open(p).convert("RGB")
        # center crop square-ish
        s=min(ph.size); ph=ph.crop(((ph.width-s)//2,0,(ph.width+s)//2,s)).resize((620,620))
        mask=Image.new("L",(620,620),0); ImageDraw.Draw(mask).rounded_rectangle([0,0,620,620],radius=48,fill=255)
        img.paste(ph,(230,max(y,720)),mask); d=ImageDraw.Draw(img,"RGBA")
        t="Jacob Levy, founder"; d.text(((W-d.textlength(t,font=font(B,40)))/2,max(y,720)+652),t,font=font(B,40),fill=WHITE)
    elif kind=="steps":
        items=spec["items"]; yy=max(y,760)
        for i,it in enumerate(items,1):
            d.ellipse([72,yy,72+76,yy+76],fill=ORANGE if i==len(items) else (30,64,95),outline=WHITE,width=3)
            d.text((72+26,yy+14),str(i),font=font(B,42),fill=WHITE)
            draw_text(d,184,yy+8,it,font(B,46),WHITE,820,1.1); yy+=132
    # caption bar
    cap=spec["caption"]; rr(d,[48,H-300,W-48,H-92],36,(0,0,0,178))
    draw_text(d,84,H-268,cap,font(B,44),WHITE,912,1.16,align="center")
    # progress placeholder (ffmpeg overlay not needed; scene dots)
    return img.convert("RGB")

VIDEOS={
 "01-hear-it-first-15s":{"dur":15,"scenes":[
   dict(kicker="For trade shops",headline="You can't answer. They won't leave a voicemail.",sub="The next shop on Google gets the call.",caption="You can't answer. They won't leave a voicemail."),
   dict(kicker="Trade Toolsmith",headline="It answers as your shop.",sub="Name. Job. Address. Preferred time.",card="phone",phone=dict(shop="Your shop",caller="Maria Gonzalez",job="Burst pipe flooding the kitchen"),caption="Trade Toolsmith answers as your shop."),
   dict(kicker="No reply needed",headline="You get the lead by text.",sub="Emergencies text you right away. Every lead saved.",card="checks",items=["Short text alert","Saved to your Lead Board","Tap to call back"],caption="You get the lead by text. Saved to your board."),
   dict(kicker="Hear it first",headline="Hear it as your shop. Then decide.",card="offer",caption="Hear it as your shop before you pay.")]},
 "02-hear-it-first-30s":{"dur":30,"scenes":[
   dict(kicker="The old way",headline="Every answering service wants your card first.",sub="Minutes. Bundles. A sales call.",caption="Every answering service wants your card first."),
   dict(kicker="Trade Toolsmith",headline="We let you hear it first.",sub="As your shop. Before a card.",card="checks",items=["Shop setup","Hear a test call","Then decide"],caption="We let you hear it answer as your shop first."),
   dict(kicker="On the job",headline="Hands busy? Calls still get answered.",sub="In your shop's name, day or night.",card="phone",phone=dict(shop="Your shop",caller="David Martinez",job="Water heater leaking in the garage"),caption="Missed calls become leads, not voicemail."),
   dict(kicker="Lead Board",headline="Every lead. One board.",sub="Call, text, and job value in one place.",card="checks",items=["Lead saved","Owner alerted by text","You confirm the appointment"],caption="Every lead saved. You confirm the appointment."),
   dict(kicker="Keep your number",headline="Forwarding is the last step.",sub="Not the first. Your number stays yours.",card="steps",items=["Sign in","Shop setup","Hear a test call","Card, then forwarding"],caption="Keep your number. Forwarding is the last step."),
   dict(kicker="Founding offer",headline="Proof before payment.",card="offer",caption="$0 for 30 days after activation. No setup fee.")]},
 "03-founder-guarantee-30s":{"dur":30,"scenes":[
   dict(kicker="Founder guarantee",headline="I'm Jacob Levy.",sub="Founder of Trade Toolsmith.",card="founder",caption="I'm Jacob Levy, founder of Trade Toolsmith."),
   dict(kicker="In writing",headline="Here's my guarantee.",card="checks",items=["$0 for 30 days after activation","Cancel before day 31, pay nothing","No setup fee"],caption="$0 for 30 days after activation."),
   dict(kicker="Keep your number",headline="Forwarding is last.",sub="Not first. Your number stays yours.",card="steps",items=["Sign in","Shop setup","Hear a test call","Card, then forwarding"],caption="Keep your number. Forwarding is the last step."),
   dict(kicker="Hear it first",headline="Before you enter a card.",sub="Hear it answer as your shop.",card="phone",phone=dict(shop="Your shop",caller="Maria Gonzalez",job="Burst pipe flooding the kitchen"),caption="Hear it as your shop before you enter a card."),
   dict(kicker="Direct support",headline="Need help? Talk to me.",sub="Direct support from Jacob.",card="checks",items=["No ticket maze","Plain answers","Built for the trades"],caption="If you need help, you talk to me directly."),
   dict(kicker="Founding shops",headline="First 10 shops lock $197/month.",card="offer",caption="First 10 shops lock in $197 a month.")]},
 "04-plumbing-15s":{"dur":15,"scenes":[
   dict(kicker="For plumbers",headline="Under a sink when the emergency call comes?",sub="You can't answer. They call the next plumber.",caption="Under a sink when the emergency call comes?"),
   dict(kicker="Trade Toolsmith",headline="It answers as your plumbing shop.",card="phone",phone=dict(shop="Your plumbing shop",caller="Maria Gonzalez",job="Burst pipe flooding the kitchen"),caption="It answers as your plumbing shop."),
   dict(kicker="Lead captured",headline="The job lands on your phone.",sub="Short text. Saved to your Lead Board.",card="checks",items=["Emergency text right away","Name, job, address","Tap to call back"],caption="You get the lead by text. No reply needed."),
   dict(kicker="Hear it first",headline="Hear it as your shop. Then decide.",card="offer",caption="Hear it as your shop before you pay.")]},
 "05-hvac-15s":{"dur":15,"scenes":[
   dict(kicker="For HVAC shops",headline="In an attic when the AC call comes?",sub="You can't answer. They call the next shop.",caption="In an attic when the AC call comes?"),
   dict(kicker="Trade Toolsmith",headline="It answers as your HVAC shop.",card="phone",phone=dict(shop="Your HVAC shop",caller="James Carter",job="AC out, house at 84 degrees",urgency="Urgent"),caption="It answers as your HVAC shop."),
   dict(kicker="Lead captured",headline="The job lands on your phone.",sub="Short text. Saved to your Lead Board.",card="checks",items=["Urgent lead, one text right away","Name, job, address","Tap to call back"],caption="You get the lead by text. No reply needed."),
   dict(kicker="Hear it first",headline="Hear it as your shop. Then decide.",card="offer",caption="Hear it as your shop before you pay.")]},
}

def srt_time(s):
    return f"{int(s//3600):02d}:{int(s%3600//60):02d}:{s%60:06.3f}".replace(".",",")
def vtt_time(s):
    return f"{int(s//3600):02d}:{int(s%3600//60):02d}:{s%60:06.3f}"

for name,v in VIDEOS.items():
    scenes=v["scenes"]; seg=v["dur"]/len(scenes)
    imgs=[]
    for i,s in enumerate(scenes):
        im=scene(s); p=os.path.join(ROOT,"storyboards",f"{name}-scene{i+1}.png")
        im.save(p); imgs.append(p)
    # captions
    with open(os.path.join(ROOT,"captions",name+".srt"),"w") as f:
        for i,s in enumerate(scenes):
            f.write(f"{i+1}\n{srt_time(i*seg)} --> {srt_time((i+1)*seg)}\n{s['caption']}\n\n")
    with open(os.path.join(ROOT,"captions",name+".vtt"),"w") as f:
        f.write("WEBVTT\n\n")
        for i,s in enumerate(scenes):
            f.write(f"{vtt_time(i*seg)} --> {vtt_time((i+1)*seg)}\n{s['caption']}\n\n")
    # ffmpeg: stills, slight zoom, crossfade, silent audio
    inputs=[]; filters=[]
    for i,p in enumerate(imgs):
        inputs += ["-loop","1","-t",str(seg+0.5),"-i",p]
        filters.append(f"[{i}:v]scale=1188:2112,zoompan=z='min(zoom+0.0006,1.06)':d={int((seg+0.5)*30)}:s=1080x1920:fps=30,setsar=1[v{i}]")
    cur="v0"; offset=seg-0.4
    for i in range(1,len(imgs)):
        out=f"x{i}"; filters.append(f"[{cur}][v{i}]xfade=transition=fade:duration=0.4:offset={offset:.2f}[{out}]")
        cur=out; offset+=seg-0.4
    out=os.path.join(ROOT,"mp4",name+".mp4")
    cmd=["ffmpeg","-y",*inputs,"-f","lavfi","-t",str(v["dur"]),"-i","anullsrc=channel_layout=stereo:sample_rate=48000",
         "-filter_complex",";".join(filters),"-map",f"[{cur}]","-map",f"{len(imgs)}:a",
         "-t",str(v["dur"]),"-r","30","-c:v","libx264","-pix_fmt","yuv420p","-profile:v","high","-crf","18","-preset","medium",
         "-c:a","aac","-b:a","128k","-movflags","+faststart",out]
    print("render",name,flush=True)
    subprocess.run(cmd,check=True,capture_output=True,text=True)
print("done")
