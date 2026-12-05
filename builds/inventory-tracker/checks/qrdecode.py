import sys, cv2
img = cv2.imread(sys.argv[1])
d = cv2.QRCodeDetector()
val, pts, _ = d.detectAndDecode(img)
if not val:
    img = cv2.resize(img, None, fx=3, fy=3, interpolation=cv2.INTER_NEAREST)
    val, pts, _ = d.detectAndDecode(img)
print(val)
