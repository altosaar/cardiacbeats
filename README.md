# cardiacbeats

Video-based pulse rate monitoring (rPPG) in the browser.

This is a copy of [heartbeat-js](https://github.com/prouast/heartbeat-js) by
Philipp Rouast (via the [jaanli/heartbeat-js](https://github.com/jaanli/heartbeat-js)
fork), with one change: `index.js` loads OpenCV.js 3.4 instead of `master`,
since newer OpenCV.js builds break the demo.

## Running locally

Serve the directory with any static file server, then open
http://localhost:8080/ and allow camera access:

```
npx http-server -p 8080
```

or

```
python3 -m http.server 8080
```

`localhost` counts as a secure context, so the webcam works over plain HTTP.

## License

GPL-3.0, inherited from heartbeat-js. See [LICENSE](LICENSE).

`haarcascade_frontalface_alt.xml` is from OpenCV and carries its own Intel
License Agreement in the file header.
