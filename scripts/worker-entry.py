"""Run the translation protocol or check the frozen kernel imports."""

import sys
from multiprocessing import freeze_support


def main():
    from pdf2zh.nimi_worker import main as translate

    if sys.argv[1:] == ["--check", "precise"]:
        from pdf2zh.nimi_precise import run_precise

        print(run_precise.__name__)
    elif sys.argv[1:] == ["--check", "fast"]:
        from pdf2zh.high_level import translate_stream
        from pdf2zh.translator import BaseTranslator
        from pdf2zh.ultrafast import extract_layout

        print(
            translate_stream.__name__, BaseTranslator.__name__, extract_layout.__name__
        )
    else:
        translate()


if __name__ == "__main__":
    freeze_support()
    main()
