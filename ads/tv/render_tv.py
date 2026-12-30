import os, subprocess, textwrap
from PIL import Image, ImageDraw, ImageFont
BASE=os.path.expanduser("~/workspace/your_files/Trade-Toolsmith-TV-Ads")
W,H=1920,1080
NAVY=(7,27,45); ORANGE=(255,107,26); GREEN=(22,163,74); WHITE=(255,255,255); LIGHT=(226,232,240); CARD=(255,255,255); DARK=(15,23,42)
FB="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"; FR="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
def f(s,b=True): return ImageFont.truetype(FB if b else FR,s)
def wrap(d,text,font,maxw):
    words=text.split(); lines=[]; cur=""
    for w in words:
        t=(cur+" "+w).strip()
        if d.textlength(t,font=font)<=maxw: cur=t
        else: lines.append(cur); cur=w
    if cur: lines.append(cur)
    return lines
def text(d,x,y,s,size,color=WHITE,maxw=1050,lh=1.12,bold=True):
    font=f(size,bold)
    for line in wrap(d,s,font,maxw):
        d.text((x,y),line,font=font,fill=color); y+=int(size*lh)
    return y
def rr(d,box,r,fill): d.rounded_rectangle(box,radius=r,fill=fill)
def brand(d):
    rr(d,(70,55,150,135),18,ORANGE); d.text((92,72),"T",font=f(52),fill=WHITE)
    d.text((170,72),"Trade Toolsmith",font=f(44),fill=WHITE)
def phone(d,x=1250,y=170,lead=True):
    rr(d,(x,y,x+470,y+760),55,(15,23,42)); rr(d,(x+22,y+22,x+448,y+738),40,WHITE)
    d.text((x+55,y+55),"Incoming call",font=f(34,False),fill=(100,116,139))
    d.text((x+55,y+105),"Maria Gonzalez",font=f(42),fill=DARK)
    text(d,x+55,y+175,"Burst pipe flooding kitchen",34,(71,85,105),360)
    rr(d,(x+55,y+300,x+415,y+390),24,(220,252,231))
    text(d,x+80,y+322,"Answered in your shop's name",30,(21,101,52),320)
    if lead:
        rr(d,(x+55,y+430,x+415,y+610),24,(240,253,244))
        d.ellipse((x+80,y+460,x+140,y+520),fill=GREEN); d.text((x+93,y+468),"✓",font=f(38),fill=WHITE)
        text(d,x+160,y+455,"Lead captured",38,DARK,240)
        text(d,x+80,y+535,"Alert texted to you",32,(71,85,105),320)
    rr(d,(x+55,y+645,x+415,y+715),35,ORANGE); d.text((x+120,y+660),"Call back",font=f(36),fill=WHITE)
def scene(kind):
    im=Image.new("RGB",(W,H),NAVY); d=ImageDraw.Draw(im); brand(d)
    if kind=="hook":
        text(d,90,250,"Contractors:",64,ORANGE,1050)
        text(d,90,340,"That missed call just called your competitor.",92,WHITE,1080)
        text(d,90,650,"Hear it answer as your shop — before you pay.",44,LIGHT,1050)
        phone(d)
    elif kind=="pain":
        text(d,90,240,"Hands on the tools.",84,WHITE,1080)
        text(d,90,360,"Phone ringing. Job on the line.",84,WHITE,1080)
        text(d,90,560,"Voicemail doesn't win emergency jobs.",48,LIGHT,1050)
        phone(d,lead=False)
    elif kind=="demo":
        text(d,90,240,"It answers missed calls in your shop's name.",76,WHITE,1080)
        y=500
        for s in ["Gets the job details","Saves the lead","Texts you the alert"]:
            d.ellipse((90,y,150,y+60),fill=GREEN); d.text((103,y+8),"✓",font=f(38),fill=WHITE)
            d.text((180,y+5),s,font=f(48),fill=WHITE); y+=95
        phone(d)
    elif kind=="checks":
        text(d,90,220,"Proof before payment.",84,WHITE,1080); y=390
        for s in ["Hear a test call first","Keep your number","You confirm every appointment"]:
            d.ellipse((90,y,150,y+60),fill=GREEN); d.text((103,y+8),"✓",font=f(38),fill=WHITE)
            d.text((180,y+5),s,font=f(48),fill=WHITE); y+=100
        phone(d)
    elif kind=="founder":
        text(d,90,240,"I'm Jacob Levy, founder.",68,WHITE,1100)
        text(d,90,370,"Direct support from me. No call-center maze.",52,LIGHT,1000)
        text(d,90,540,"Built for the trades. Priced flat.",52,WHITE,1000)
        try:
            p=Image.open(os.path.expanduser("~/workspace/your_files/Trade-Toolsmith-Ads-Fortune500/creatives/founder.jpg")).convert("RGB")
            p=p.resize((520,520)); im.paste(p,(1280,250))
        except Exception: phone(d)
    elif kind=="offer":
        text(d,90,220,"Founding shops:",56,ORANGE,1100)
        text(d,90,300,"$0 for 30 days after activation",88,WHITE,1150)
        text(d,90,530,"Then $197/month locked in. No setup fee.",52,LIGHT,1150)
        text(d,90,650,"First 10 shops. Cancel before day 31 and pay nothing.",44,WHITE,1150)
        phone(d)
    elif kind=="cta":
        text(d,90,230,"Scan to hear it as your shop.",84,WHITE,1050)
        text(d,90,430,"tradetoolsmith.com",64,ORANGE,1050)
        text(d,90,540,"Claim a founding spot",52,WHITE,1050)
        text(d,90,640,"$0 for 30 days after activation · No setup fee",40,LIGHT,1050)
        qr=Image.open(os.path.join(BASE,"qr.png")).convert("RGB").resize((560,560))
        rr(d,(1240,210,1860,830),36,WHITE); im.paste(qr,(1270,240))
        d.text((1280,850),"Point your phone camera here",font=f(34),fill=WHITE)
    return im

SPOTS={
 "tv-01-hear-it-first-15s":[("hook",3,"Contractors: that missed call just called your competitor."),("demo",4,"Trade Toolsmith answers in your shop's name and texts you the lead."),("offer",3,"Founding shops: $0 for 30 days after activation. No setup fee."),("cta",5,"Scan now. Hear it as your shop at tradetoolsmith.com.")],
 "tv-02-hear-it-first-30s":[("hook",3,"Contractors: that missed call just called your competitor."),("pain",5,"Hands on the tools, phone ringing, job on the line. Voicemail doesn't win emergency jobs."),("demo",7,"Trade Toolsmith answers missed calls in your shop's name, gets the job details, saves the lead, and texts you the alert."),("checks",5,"Hear a test call before you pay. Keep your number. You confirm every appointment."),("offer",3,"Founding shops: $0 for 30 days after activation, then $197 a month locked in. No setup fee."),("cta",7,"Scan now to hear it as your shop. tradetoolsmith.com. Claim a founding spot.")],
 "tv-03-founder-60s":[("hook",5,"Contractors: that missed call just called your competitor."),("pain",10,"You're under a sink, in an attic, or driving between jobs. The phone rings. You can't answer. That caller needs help now, and voicemail gives them one reason to tap the next shop."),("demo",15,"Trade Toolsmith answers missed calls in your shop's name. It asks for the job details, saves the lead to your Lead Board, and texts you a short alert you can act on. Emergencies break through right away."),("founder",10,"I'm Jacob Levy, founder of Trade Toolsmith in Monroe, Louisiana. Built for the trades, priced flat, with direct support from me."),("checks",5,"Hear a test call before you pay. Keep your number. Forwarding goes on last."),("offer",5,"Founding shops get $0 for 30 days after activation, then $197 a month locked in. No setup fee."),("cta",10,"Scan now to hear it answer as your shop. Go to tradetoolsmith.com and claim a founding spot.")],
}
# QR via node qrcode in repo
node_code="const QR=require('/home/hatch/workspace/projects/unified-v6-inspect/repo/node_modules/qrcode');QR.toFile(process.argv[1],'https://tradetoolsmith.com/signup.html?utm_source=tv&utm_medium=qr&utm_campaign=founding',{width:900,margin:2},e=>{if(e)throw e})"
subprocess.run(["node","-e",node_code,os.path.join(BASE,"qr.png")],check=True)
for name,scenes in SPOTS.items():
    frames=[]; t=0; srt=[]
    for i,(kind,dur,vo) in enumerate(scenes):
        p=os.path.join(BASE,"storyboards",f"{name}-scene{i+1}.png"); scene(kind).save(p); frames.append((p,dur))
        def ts(x): return f"00:{int(x//60):02d}:{int(x%60):02d},000"
        srt.append(f"{i+1}\n{ts(t)} --> {ts(t+dur)}\n{vo}\n"); t+=dur
    open(os.path.join(BASE,"captions",name+".srt"),"w").write("\n".join(srt))
    open(os.path.join(BASE,"captions",name+".vtt"),"w").write("WEBVTT\n\n"+"\n".join(srt).replace(",000",".000"))
    lst=os.path.join(BASE,name+".txt")
    with open(lst,"w") as fh:
        for p,dur in frames: fh.write(f"file '{p}'\nduration {dur}\n")
        fh.write(f"file '{frames[-1][0]}'\n")
    out=os.path.join(BASE,"mp4",name+".mp4"); total=sum(d for _,d in frames)
    subprocess.run(["ffmpeg","-y","-f","concat","-safe","0","-i",lst,"-f","lavfi","-i","anullsrc=r=48000:cl=stereo","-vf","fps=30,format=yuv420p","-c:v","libx264","-preset","medium","-crf","18","-c:a","aac","-shortest","-t",str(total),out],check=True,capture_output=True)
    os.remove(lst); print(name,total)
# contact sheet
imgs=[Image.open(os.path.join(BASE,"storyboards",f)) for f in sorted(os.listdir(os.path.join(BASE,"storyboards"))) if f.endswith(".png")]
cols=4; tw,th=480,270; rows=(len(imgs)+cols-1)//cols
sheet=Image.new("RGB",(cols*tw,rows*th),NAVY)
for i,im in enumerate(imgs): sheet.paste(im.resize((tw,th)),((i%cols)*tw,(i//cols)*th))
sheet.save(os.path.join(BASE,"storyboards","contact-sheet.png"))
print("frames",len(imgs))
