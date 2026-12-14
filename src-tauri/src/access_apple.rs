use block2::RcBlock;
use objc2::{
    class, msg_send,
    runtime::{AnyObject, Bool},
};
use std::sync::mpsc::Sender;

#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: &'static AnyObject;
}

// AVAuthorizationStatus and requestAccess do not construct a capture session.
pub fn microphone(request: bool, reply: Sender<&'static str>) {
    unsafe {
        let device = class!(AVCaptureDevice);
        let status: isize = msg_send![device, authorizationStatusForMediaType: AVMediaTypeAudio];
        if status == 0 && request {
            let callback = RcBlock::new(move |allowed: Bool| {
                let _ = reply.send(if allowed.as_bool() {
                    "granted"
                } else {
                    "denied"
                });
            });
            let _: () = msg_send![device, requestAccessForMediaType: AVMediaTypeAudio, completionHandler: &*callback];
        } else {
            let _ = reply.send(match status {
                3 => "granted",
                0 => "prompt",
                _ => "denied",
            });
        }
    }
}
